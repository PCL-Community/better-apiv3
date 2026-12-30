use super::{
    trust::{self, Authority},
    wire::{Current, Head, Reference},
};
use crate::{
    dsse::{self, Envelope, HEAD, Signature},
    http::ApiError,
    release::{Result, conflict, missing, model::Approval, plans, runner::Plan, sha},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use chrono::{DateTime, TimeDelta, Utc};
use serde::de::DeserializeOwned;
use serde_json::Value;
use tokio_postgres::{GenericClient, Transaction};
use uuid::Uuid;

pub fn invalid() -> ApiError {
    conflict("INVALID_PUBLICATION", "签名或发布材料与当前计划不符")
}

pub fn parse<T: DeserializeOwned>(raw: &[u8]) -> Result<T> {
    serde_json::from_slice(raw).map_err(|_| invalid())
}

pub fn encode<T: serde::Serialize>(v: &T) -> Result<Vec<u8>> {
    serde_json::to_vec(v).map_err(|_| invalid())
}

pub async fn previous(db: &impl GenericClient, channel: Uuid) -> Result<Option<Current>> {
    let row = db
        .query_opt(
            "SELECT h.envelope, i.body, d.bundle FROM channel_heads h
             JOIN release_indexes i ON i.project_id = h.project_id AND i.digest = h.index_digest
             JOIN delegations d ON d.project_id = h.project_id AND d.digest = h.delegation_digest
             WHERE h.channel_id = $1",
            &[&channel],
        )
        .await?;

    row.map(|r| {
        Ok(Current {
            envelope: parse(r.get(0))?,
            index: STANDARD.encode(r.get::<_, &[u8]>(1)),
            delegation: parse(r.get(2))?,
        })
    })
    .transpose()
}

pub async fn validate(
    db: &impl GenericClient,
    id: Uuid,
    a: &Approval,
) -> Result<(Authority, Reference)> {
    let (digest, _, p) = trust::current(db, a.project_id, a.channel_id).await?;
    let row = db
        .query_opt(
            "SELECT
                 m.index_digest, octet_length(i.body), m.delegation_digest,
                 m.previous IS NOT DISTINCT FROM h.envelope,
                 m.distribution_revision = coalesce(s.revision, 0)
             FROM publication_material m
             JOIN release_indexes i ON m.project_id = i.project_id AND m.index_digest = i.digest
             LEFT JOIN distribution_settings s ON m.project_id = s.project_id
             LEFT JOIN channel_heads h ON m.channel_id = h.channel_id
             WHERE m.plan_id = $1
               AND m.release_id = $2
               AND m.project_id = $3
               AND m.channel_id = $4",
            &[&id, &a.id, &a.project_id, &a.channel_id],
        )
        .await?
        .ok_or_else(missing)?;
    if digest != row.get::<_, &str>(2) || !row.get::<_, bool>(3) || !row.get::<_, bool>(4) {
        return Err(plans::revoked());
    }

    Ok((
        p,
        Reference {
            sha256: row.get(0),
            bytes: i64::from(row.get::<_, i32>(1)),
        },
    ))
}

pub struct Round<'a> {
    pub plan: Uuid,
    pub purpose: &'a str,
    pub name: &'a str,
    pub channel: Uuid,
    pub epoch: i64,
    pub sequence: i64,
    pub body: &'a [u8],
    pub context: Value,
    pub deadline: DateTime<Utc>,
}

impl Round<'_> {
    pub async fn register(&self, tx: &Transaction<'_>, keys: &[&str]) -> Result<Uuid> {
        if keys.is_empty() || self.deadline <= Utc::now() {
            return Err(plans::expired());
        }

        let id: Uuid = tx
            .query_one(
                "INSERT INTO signing_rounds (
                     plan_id, purpose, name, channel_id, epoch, sequence,
                     body, context, expires_at
                 )
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
                 RETURNING id",
                &[
                    &self.plan,
                    &self.purpose,
                    &self.name,
                    &self.channel,
                    &self.epoch,
                    &self.sequence,
                    &self.body,
                    &self.context,
                    &self.deadline,
                ],
            )
            .await?
            .get(0);

        for key in keys {
            tx.execute(
                "INSERT INTO signing_assignments (round_id, key_id) VALUES ($1, $2)",
                &[&id, key],
            )
            .await?;
        }

        tx.execute(
            "INSERT INTO release_effects (plan_id, name, state, external_id)
             VALUES ($1, $2, 'intent', $3)",
            &[&self.plan, &self.name, &id.to_string()],
        )
        .await?;

        Ok(id)
    }
}

pub async fn sequence(db: &impl GenericClient, channel: Uuid, epoch: i64) -> Result<i64> {
    Ok(db
        .query_one(
            "SELECT greatest(
                 coalesce(
                     (
                         SELECT max(sequence) FROM signed_heads
                         WHERE channel_id = $1 AND epoch = $2
                     ),
                     0
                 ),
                 coalesce(
                     (
                         SELECT max(sequence) FROM signing_rounds
                         WHERE channel_id = $1 AND epoch = $2
                     ),
                     0
                 )
             ) + 1",
            &[&channel, &epoch],
        )
        .await?
        .get(0))
}

pub fn external(a: &Approval) -> bool {
    let p = &a.snapshot.policy;
    p.github || p.sparkle || !p.repositories.is_empty()
}

pub async fn sign_head(tx: &Transaction<'_>, plan: &Plan, operation: &str) -> Result<()> {
    let a = &plan.a;
    let (p, index) = validate(tx, plan.id, a).await?;
    let epoch = p.epoch;
    let sequence = sequence(tx, a.channel_id, epoch).await?;
    let issued_at = Utc::now();
    let expires_at = issued_at + TimeDelta::hours(i64::from(a.snapshot.policy.lifetime_hours));

    let head = Head {
        org_id: a.org_id,
        project_id: a.project_id,
        project: a.project.clone(),
        channel_id: a.channel_id,
        channel: a.channel.clone(),
        epoch,
        policy_version: p.policy_version,
        sequence,
        operation: operation.into(),
        release_id: a.id,
        authorization_sha256: sha(&plan.raw),
        issued_at,
        expires_at,
        index,
    };

    let deadline = if plan.id == a.id {
        a.expires_at.min(expires_at)
    } else {
        expires_at
    };
    let body = encode(&head)?;

    let req = Round {
        plan: plan.id,
        purpose: operation,
        name: operation,
        channel: a.channel_id,
        epoch,
        sequence,
        body: &body,
        context: Value::Null,
        deadline,
    };

    req.register(tx, &[&p.keys[0].keyid, &p.keys[1].keyid])
        .await?;
    Ok(())
}

pub async fn completed(db: &impl GenericClient, id: Uuid, name: &str) -> Result<bool> {
    let r = db
        .query_opt(
            "SELECT completed_at IS NOT NULL, expires_at > clock_timestamp() FROM signing_rounds
             WHERE plan_id = $1 AND name = $2",
            &[&id, &name],
        )
        .await?
        .ok_or_else(missing)?;
    if !r.get::<_, bool>(1) {
        return Err(conflict("SIGNING_EXPIRED", "签名任务已过期"));
    }

    Ok(r.get(0))
}

pub async fn envelope(
    db: &impl GenericClient,
    plan: Uuid,
    name: &str,
    p: &Authority,
) -> Result<Envelope> {
    let r = db
        .query_opt(
            "SELECT id, body FROM signing_rounds
             WHERE plan_id = $1 AND name = $2 AND completed_at IS NOT NULL",
            &[&plan, &name],
        )
        .await?
        .ok_or_else(missing)?;

    let mut sigs = vec![];
    for row in db
        .query(
            "SELECT key_id, result FROM signing_assignments WHERE round_id = $1 ORDER BY key_id",
            &[&r.get::<_, Uuid>(0)],
        )
        .await?
    {
        let result = row.get::<_, Option<&[u8]>>(1).ok_or_else(invalid)?;
        sigs.push(Signature {
            keyid: row.get(0),
            sig: STANDARD.encode(result),
        });
    }

    Envelope::seal(
        HEAD,
        r.get(1),
        sigs.try_into().map_err(|_| invalid())?,
        &p.keys,
    )
    .map_err(|_| invalid())
}

pub fn verify_result(p: &Authority, key: &str, body: &[u8], bytes: &[u8]) -> Result<()> {
    p.keys
        .iter()
        .find(|k| k.keyid == key)
        .ok_or_else(invalid)?
        .verify(&dsse::pae(HEAD, body).map_err(|_| invalid())?, bytes)
        .map_err(|_| invalid())
}
