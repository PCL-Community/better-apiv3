use crate::{
    dsse::{self, Algorithm, DELEGATION, Envelope, HEAD, Key},
    http::ApiError,
    release::{Result, conflict, model::component, sha},
};
use anyhow::{Context, ensure};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashSet};
use tokio_postgres::{GenericClient, Transaction};
use uuid::Uuid;

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq, schemars::JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct FeedKey {
    pub scheme: String,
    pub key_id: String,
    pub spki_base64: String,
}

impl FeedKey {
    pub fn signing_key(&self) -> anyhow::Result<Key> {
        let algorithm = match self.scheme.as_str() {
            "ml-dsa-87" => Algorithm::MlDsa87,
            "rsa-4096" => Algorithm::Rsa4096,
            _ => anyhow::bail!("Invalid Sparkle key"),
        };

        Ok(Key {
            keyid: self.key_id.clone(),
            algorithm,
            spki_base64: self.spki_base64.clone(),
        })
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Authority {
    pub org_id: Uuid,
    pub project_id: Uuid,
    pub project: String,
    pub channel_id: Uuid,
    pub channel: String,
    pub payload_type: String,
    pub epoch: i64,
    pub policy_version: i64,
    pub keys: [Key; 2],
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sparkle_keys: Option<[FeedKey; 2]>,
}

#[derive(Serialize, Deserialize, Clone, schemars::JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PolicyFile {
    pub version: i32,
    pub revision: i32,
    pub expires_at: DateTime<Utc>,
    pub policies: Vec<Authority>,
}

#[derive(Serialize, Deserialize, Clone, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Bundle {
    pub roots: [Key; 2],
    pub delegation: Envelope,
}

#[derive(Serialize, Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "DelegationRegistration")]
pub struct Registration {
    pub fingerprints: [String; 2],
    pub bundle: Bundle,
}

impl PolicyFile {
    pub fn check(&self, roots: &[Key; 2]) -> anyhow::Result<()> {
        dsse::pair(roots)?;
        ensure!(
            self.version == 1 && self.revision > 0 && !self.policies.is_empty(),
            "Invalid policy revision or channel list"
        );

        let mut used: HashSet<_> = roots.iter().map(|k| k.keyid.as_str()).collect();
        let mut channels = HashSet::new();
        let mut names = HashSet::new();
        let mut feed_keys = HashSet::new();
        let first = &self.policies[0];

        for p in &self.policies {
            ensure!(
                !p.org_id.is_nil()
                    && !p.project_id.is_nil()
                    && !p.channel_id.is_nil()
                    && p.org_id == first.org_id
                    && p.project_id == first.project_id
                    && p.project == first.project
                    && component(&p.channel, 63)
                    && component(&p.project, 63)
                    && p.payload_type == HEAD
                    && channels.insert(p.channel_id)
                    && names.insert(&p.channel)
                    && (1..=9007199254740991).contains(&p.epoch)
                    && (1..=9007199254740991).contains(&p.policy_version),
                "Invalid channel policy"
            );

            dsse::pair(&p.keys)?;
            for key in &p.keys {
                ensure!(
                    used.insert(&key.keyid),
                    "Root and channel keys must be distinct"
                )
            }

            if let Some(feed) = &p.sparkle_keys {
                dsse::pair(&[feed[0].signing_key()?, feed[1].signing_key()?])?;
                feed_keys.extend(feed.iter().map(|k| k.key_id.as_str()));
            }
        }

        ensure!(
            used.is_disjoint(&feed_keys),
            "A feed key overlaps another signing identity"
        );

        Ok(())
    }

    pub fn channel(&self, id: Uuid) -> anyhow::Result<&Authority> {
        self.policies
            .iter()
            .find(|p| p.channel_id == id)
            .context("Missing delegated channel")
    }

    fn stale_sparkle_channels(&self, next: &[Authority]) -> Vec<Uuid> {
        next.iter()
            .filter(|policy| {
                self.channel(policy.channel_id).is_ok_and(|old| {
                    old.sparkle_keys != policy.sparkle_keys
                        && policy.policy_version <= old.policy_version
                })
            })
            .map(|policy| policy.channel_id)
            .collect()
    }

    fn check_sparkle_versions(&self, next: &[Authority]) -> Result<()> {
        if !self.stale_sparkle_channels(next).is_empty() {
            return Err(sparkle_version_required());
        }
        Ok(())
    }
}

impl Bundle {
    pub fn payload_digest(&self) -> anyhow::Result<String> {
        Ok(sha(crate::dsse::decode(&self.delegation.payload, 524288)?))
    }

    pub fn verify(&self, pins: &[String; 2]) -> anyhow::Result<PolicyFile> {
        ensure!(
            pins[0] != pins[1] && self.roots.iter().all(|k| pins.contains(&k.keyid)),
            "Unexpected delegation roots"
        );

        let file: PolicyFile =
            serde_json::from_slice(&self.delegation.verify(DELEGATION, &self.roots)?)?;
        file.check(&self.roots)?;

        Ok(file)
    }

    pub fn pins(&self) -> [String; 2] {
        self.roots.each_ref().map(|k| k.keyid.clone())
    }
}

fn invalid() -> ApiError {
    conflict(
        "DELEGATION_INVALID",
        "请核对授权范围、有效期、根公钥和两份签名",
    )
}

pub fn required() -> ApiError {
    conflict("DELEGATION_REQUIRED", "请先在签名密钥中登记有效的频道授权")
}

pub fn sparkle_version_required() -> ApiError {
    conflict(
        "SPARKLE_POLICY_VERSION_REQUIRED",
        "更改 Sparkle 分发设置或签名公钥后，请提高相关频道的策略版本，保存后重新登记频道授权",
    )
}

pub async fn policies(db: &impl GenericClient, project: Uuid) -> Result<Vec<Authority>> {
    let mut feeds = vec![];
    for r in db
        .query(
            "SELECT key_id, material, algorithm FROM distribution_keys
             WHERE project_id = $1 AND usage = 'sparkle' AND revoked_at IS NULL AND retired_at IS NULL
             ORDER BY algorithm",
            &[&project],
        )
        .await?
    {
        feeds.push(FeedKey {
            scheme: if r.get::<_, &str>(2) == "ml-dsa-87" {
                "ml-dsa-87"
            } else {
                "rsa-4096"
            }
            .into(),
            key_id: r.get(0),
            spki_base64: r.get(1),
        });
    }

    let mut list = vec![];
    for r in db
        .query(
            "SELECT
                 p.organization_id, p.slug, c.id, c.slug, s.settings,
                 coalesce(
                     (
                         SELECT jsonb_agg(public_key ORDER BY algorithm) FROM signing_identities
                         WHERE channel_id = c.id AND epoch = (s.settings->>'epoch')::bigint
                     ),
                     '[]'
                 ),
                 EXISTS (SELECT FROM active_heads WHERE channel_id = c.id)
             FROM projects p
             JOIN channels c ON c.project_id = p.id
             JOIN channel_policies s ON s.channel_id = c.id
             WHERE p.id = $1
             ORDER BY c.slug",
            &[&project],
        )
        .await?
    {
        let config: crate::release::model::Policy = crate::release::decode(r.get(4))?;
        let keys: Vec<Key> = crate::release::decode(r.get(5))?;
        if keys.is_empty() && !r.get::<_, bool>(6) {
            continue;
        }

        let keys = keys
            .try_into()
            .map_err(|_| conflict("SIGNER_NOT_CONFIGURED", "请为已配置的频道登记两把签名公钥"))?;

        let sparkle_keys = if config.sparkle {
            Some(feeds.clone().try_into().map_err(|_| {
                conflict("DISTRIBUTION_NOT_CONFIGURED", "请先登记 Sparkle 双签公钥")
            })?)
        } else {
            None
        };

        list.push(Authority {
            org_id: r.get(0),
            project_id: project,
            project: r.get(1),
            channel_id: r.get(2),
            channel: r.get(3),
            payload_type: HEAD.into(),
            epoch: config.epoch,
            policy_version: config.policy_version,
            keys,
            sparkle_keys,
        });
    }

    Ok(list)
}

pub async fn latest(
    db: &impl GenericClient,
    project: Uuid,
) -> Result<Option<(String, Bundle, PolicyFile)>> {
    let Some(r) = db
        .query_opt(
            "SELECT digest, bundle FROM delegations
             WHERE project_id = $1
             ORDER BY revision DESC LIMIT 1",
            &[&project],
        )
        .await?
    else {
        return Ok(None);
    };

    let bundle: Bundle = serde_json::from_slice(r.get(1)).map_err(|_| invalid())?;
    let file = bundle.verify(&bundle.pins()).map_err(|_| invalid())?;
    Ok(Some((r.get(0), bundle, file)))
}

pub async fn current(
    db: &impl GenericClient,
    project: Uuid,
    channel: Uuid,
) -> Result<(String, Bundle, Authority)> {
    let (digest, bundle, file) = latest(db, project).await?.ok_or_else(required)?;
    let p = file.channel(channel).map_err(|_| required())?;
    let active = policies(db, project)
        .await?
        .into_iter()
        .find(|p| p.channel_id == channel)
        .ok_or_else(required)?;

    if file.expires_at <= Utc::now() || p != &active {
        return Err(required());
    }

    Ok((digest, bundle, active))
}

pub async fn summary(
    db: &impl GenericClient,
    project: Uuid,
    proposed: &[Authority],
) -> Result<Value> {
    let item = latest(db, project).await?;
    let mut ready = BTreeMap::new();

    if let Some((digest, bundle, file)) = item {
        let stale = file.stale_sparkle_channels(proposed);
        if file.expires_at > Utc::now() {
            for channel in file.policies {
                ready.insert(
                    channel.channel_id,
                    json!({
                        "epoch": channel.epoch,
                        "policyVersion": channel.policy_version,
                        "sparkle": channel.sparkle_keys.is_some(),
                    }),
                );
            }
        }

        Ok(json!({
            "digest": digest,
            "revision": file.revision,
            "expiresAt": file.expires_at,
            "pins": bundle.pins(),
            "channels": ready,
            "staleSparkleChannels": stale,
        }))
    } else {
        Ok(Value::Null)
    }
}

pub async fn export(
    db: &impl GenericClient,
    project: Uuid,
    expires: DateTime<Utc>,
) -> Result<PolicyFile> {
    let policies = policies(db, project).await?;
    let revision = match latest(db, project).await? {
        None => 1,
        Some((_, _, previous)) => {
            previous.check_sparkle_versions(&policies)?;
            previous.revision.checked_add(1).ok_or_else(invalid)?
        }
    };

    if policies.is_empty() || expires <= Utc::now() {
        return Err(invalid());
    }

    Ok(PolicyFile {
        version: 1,
        revision,
        expires_at: expires,
        policies,
    })
}

pub async fn register(tx: &Transaction<'_>, project: Uuid, input: Registration) -> Result<String> {
    tx.query_one(
        "SELECT id FROM projects WHERE id = $1 FOR NO KEY UPDATE",
        &[&project],
    )
    .await?;

    let Registration {
        bundle,
        fingerprints,
    } = input;
    let file = bundle.verify(&fingerprints).map_err(|_| invalid())?;
    let bytes = serde_json::to_vec(&bundle).map_err(|_| invalid())?;
    let current = latest(tx, project).await?;

    if bytes.len() > 524288
        || file.expires_at <= Utc::now()
        || file.revision
            != current
                .as_ref()
                .map_or(Some(1), |(_, _, f)| f.revision.checked_add(1))
                .ok_or_else(invalid)?
        || file.policies != policies(tx, project).await?
    {
        return Err(invalid());
    }

    if let Some((_, prev, previous)) = &current {
        if !prev.roots.iter().all(|k| fingerprints.contains(&k.keyid)) {
            return Err(invalid());
        }

        previous.check_sparkle_versions(&file.policies)?;
        for p in &file.policies {
            if let Ok(old) = previous.channel(p.channel_id)
                && (p.epoch < old.epoch
                    || p.policy_version < old.policy_version
                    || p.epoch == old.epoch && p.keys != old.keys
                    || p.policy_version == old.policy_version && p != old)
            {
                return Err(invalid());
            }
        }
    }

    let digest = sha(&bytes);
    tx.execute(
        "INSERT INTO delegations (project_id, revision, bundle, expires_at)
         VALUES ($1, $2, $3, $4)",
        &[&project, &file.revision, &bytes, &file.expires_at],
    )
    .await?;

    for p in file.policies {
        let Some(h) = tx
            .query_opt(
                "SELECT envelope, release_id FROM channel_heads
                 WHERE channel_id = $1 AND epoch = $2 AND policy_version = $3",
                &[&p.channel_id, &p.epoch, &p.policy_version],
            )
            .await?
        else {
            continue;
        };

        let head: Envelope = serde_json::from_slice(h.get(0)).map_err(|_| invalid())?;
        head.verify(HEAD, &p.keys).map_err(|_| invalid())?;

        let feed_ids = p
            .sparkle_keys
            .as_ref()
            .map(|keys| keys.iter().map(|k| k.key_id.clone()).collect::<Vec<_>>())
            .unwrap_or_default();

        if tx
            .query_opt(
                "SELECT FROM sparkle_publications
                 WHERE channel_id = $1 AND is_current AND keys IS DISTINCT FROM $2::text[]
                 LIMIT 1",
                &[&p.channel_id, &feed_ids],
            )
            .await?
            .is_none()
        {
            tx.execute(
                "UPDATE active_heads SET delegation_digest = $2 WHERE channel_id = $1",
                &[&p.channel_id, &digest],
            )
            .await?;
        }
    }

    if tx
        .query_opt(
            "SELECT FROM release_plans p
             JOIN channel_heads h
               ON h.project_id = p.project_id
              AND convert_from(p.approval, 'UTF8')::jsonb->>'baselineRelease'
                  = h.release_id::text
             WHERE p.project_id = $1
               AND p.scheduled
               AND p.state NOT IN ('published', 'cancelled', 'failed')
               AND h.delegation_digest IS DISTINCT FROM $2
             LIMIT 1",
            &[&project, &digest],
        )
        .await?
        .is_some()
    {
        return Err(conflict("BASELINE_IN_USE", "定时发布正在使用当前授权"));
    }

    Ok(digest)
}
