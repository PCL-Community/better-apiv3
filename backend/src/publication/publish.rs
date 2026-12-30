use super::{
    round::{self, invalid},
    targets, trust,
    wire::{Head, Index, Package},
};
use crate::{
    jobs::{Lease, Outcome},
    mirrors,
    release::{
        self, Result, files, plans,
        runner::{self, Plan},
        sha,
    },
    worker::Worker,
};
use chrono::{TimeDelta, Utc};
use serde_json::json;
use tokio_postgres::{GenericClient, Transaction};
use uuid::Uuid;

pub fn base(w: &Worker) -> Result<&str> {
    Ok(&w
        .config
        .release
        .as_ref()
        .ok_or_else(release::unavailable)?
        .public_base_url)
}

async fn freeze(
    w: &Worker,
    tx: &Transaction<'_>,
    plan: &Plan,
    deltas: &[super::delta::Derived],
    packages: &[Package],
) -> Result<()> {
    let a = &plan.a;
    if super::delivery::load(tx, a.project_id)
        .await?
        .1
        .for_policy(&a.snapshot.policy)
        != a.snapshot.delivery
    {
        return Err(plans::revoked());
    }

    let (delegation, _, _) = trust::current(tx, a.project_id, a.channel_id).await?;
    let prior = tx
        .query_opt(
            "SELECT envelope, index_digest, release_id FROM channel_heads WHERE channel_id = $1",
            &[&a.channel_id],
        )
        .await?;

    let index_digest = if plan.action == "publish" {
        let saved = files::load(tx, a.id, plan.attempt).await?;
        files::complete(a, &saved)?;
        let mut index = Index::new(a);

        for f in &saved {
            let urls = if a.snapshot.policy.mirrors && f.meta.target.is_some() {
                mirrors::available(tx, &f.object)
                    .await?
                    .into_iter()
                    .map(|v| v["url"].as_str().map(str::to_owned).ok_or_else(invalid))
                    .collect::<Result<_>>()?
            } else {
                vec![]
            };

            let mut patches = vec![];
            for d in deltas.iter().filter(|d| d.target == f.meta.name) {
                if prior.as_ref().is_none_or(|r| r.get::<_, Uuid>(2) != d.base) {
                    return Err(plans::revoked());
                }

                d.storage.commit(tx).await?;
                tx.execute(
                    "INSERT INTO release_patches (
                         project_id, plan_id, name, object_id, base_release
                     )
                     VALUES ($1, $2, $3, $4, $5)",
                    &[
                        &a.project_id,
                        &a.id,
                        &d.patch.name,
                        &d.storage.object.id,
                        &d.base,
                    ],
                )
                .await?;

                patches.push(d.patch.clone());
            }

            let repos = if let Some(t) = &f.meta.target
                && t.platform == "linux"
            {
                a.snapshot
                    .policy
                    .repositories
                    .iter()
                    .map(|kind| {
                        packages
                            .iter()
                            .find(|p| p.repository == *kind && p.arch == t.arch)
                            .cloned()
                            .ok_or_else(invalid)
                    })
                    .collect::<Result<_>>()?
            } else {
                vec![]
            };

            index.add(a, base(w)?, &f.meta, urls, patches, repos);
        }

        let bytes = round::encode(&index)?;
        if bytes.len() > 16 << 20 {
            return Err(invalid());
        }

        tx.query_one(
            "INSERT INTO release_indexes (project_id, channel_id, release_id, body)
             VALUES ($1, $2, $3, $4)
             RETURNING digest",
            &[&a.project_id, &a.channel_id, &a.id, &bytes],
        )
        .await?
        .get::<_, String>(0)
    } else {
        let prev = prior.as_ref().ok_or_else(invalid)?;
        if prev.get::<_, Uuid>(2) != a.id {
            return Err(plans::revoked());
        }

        prev.get(1)
    };

    let prev = prior.as_ref().map(|r| r.get::<_, &[u8]>(0));
    tx.execute(
        "INSERT INTO publication_material (
             plan_id, project_id, channel_id, release_id, delegation_digest, index_digest,
             distribution_revision, previous
         )
         VALUES (
             $1, $2, $3, $4, $5, $6,
             coalesce((SELECT revision FROM distribution_settings WHERE project_id = $2), 0), $7
         )",
        &[
            &plan.id,
            &a.project_id,
            &a.channel_id,
            &a.id,
            &delegation,
            &index_digest,
            &prev,
        ],
    )
    .await?;

    Ok(())
}

pub async fn state(tx: &Transaction<'_>, plan: &Plan, next: &str) -> Result<()> {
    tx.execute(
        "UPDATE release_plans SET state = $2 WHERE id = $1",
        &[&plan.id, &next],
    )
    .await?;

    Ok(())
}

async fn check_files(w: &Worker, plan: &Plan) -> Result<()> {
    let a = &plan.a;
    let list = files::load(&**w.db.get().await?, a.id, plan.attempt).await?;
    files::complete(a, &list)?;

    for f in list {
        w.store.verify(&f.object).await?;
    }

    Ok(())
}

async fn verify_index(db: &impl GenericClient, plan: &Plan, h: &Head) -> Result<()> {
    let a = &plan.a;
    let row = db
        .query_one(
            "SELECT body FROM release_indexes WHERE project_id = $1 AND digest = $2",
            &[&a.project_id, &h.index.sha256],
        )
        .await?;

    let i = Index::parse(row.get(0), h).map_err(|_| invalid())?;
    if a.version != i.version
        || a.version_code != i.version_code
        || a.commit != i.commit
        || i.repository_id != a.repository_id
        || i.changes != a.changes
    {
        return Err(invalid());
    }

    if plan.action == "publish" {
        let saved = files::load(db, a.id, plan.attempt).await?;
        files::complete(a, &saved)?;
        if i.files.len() != saved.len() {
            return Err(invalid());
        }

        for (f, s) in i.files.iter().zip(&saved) {
            if f.name != s.meta.name || f.sha256 != s.object.digest || f.bytes != s.object.bytes {
                return Err(invalid());
            }

            if s.meta.target.is_some() && a.snapshot.policy.mirrors {
                let current = mirrors::available(db, &s.object).await?;
                let t = i
                    .targets
                    .iter()
                    .find(|t| t.name == s.meta.name)
                    .ok_or_else(invalid)?;

                if current
                    .iter()
                    .any(|m| m["required"] == true && !t.mirrors.iter().any(|u| m["url"] == *u))
                {
                    return Err(release::conflict(
                        "MIRROR_NOT_READY",
                        "已签署的镜像地址与当前配置不一致",
                    ));
                }
            }
        }
    }

    Ok(())
}

async fn activate(tx: &Transaction<'_>, plan: &Plan) -> Result<()> {
    let a = &plan.a;
    let (p, index) = round::validate(tx, plan.id, a).await?;
    let h = round::envelope(tx, plan.id, &plan.action, &p).await?;
    let head = Head::verify(&h, &p).map_err(|_| invalid())?;

    if head.operation != plan.action
        || head.release_id != a.id
        || head.authorization_sha256 != sha(&plan.raw)
        || head.index != index
        || head.expires_at <= Utc::now()
        || !round::completed(tx, plan.id, &plan.action).await?
    {
        return Err(invalid());
    }

    verify_index(tx, plan, &head).await?;
    let bytes = round::encode(&h)?;

    let n = tx
        .execute(
            "INSERT INTO signed_heads (
                 project_id, channel_id, epoch, sequence, policy_version, action, release_id,
                 index_digest, envelope
             )
             SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9
             WHERE NOT EXISTS (
                 SELECT FROM signed_heads WHERE channel_id = $2 AND (epoch, sequence) >= ($3, $4)
             )",
            &[
                &a.project_id,
                &a.channel_id,
                &p.epoch,
                &head.sequence,
                &p.policy_version,
                &plan.action,
                &a.id,
                &index.sha256,
                &bytes,
            ],
        )
        .await?;
    if n != 1 {
        return Err(invalid());
    }

    let renewal = targets::activate(
        tx,
        plan,
        head.expires_at - TimeDelta::hours(i64::from(a.snapshot.policy.renew_hours)),
    )
    .await?;

    tx.execute(
        "INSERT INTO active_heads (channel_id, project_id, epoch, sequence, delegation_digest)
         SELECT channel_id, project_id, $2, $3, delegation_digest FROM publication_material
         WHERE plan_id = $1
         ON CONFLICT (channel_id) DO UPDATE
         SET
             epoch = excluded.epoch,
             sequence = excluded.sequence,
             delegation_digest = excluded.delegation_digest",
        &[&plan.id, &p.epoch, &head.sequence],
    )
    .await?;

    let paused = plan.action == "pause";
    tx.execute(
        "INSERT INTO channel_maintenance (channel_id, renewal_at, expires_at, paused)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (channel_id) DO UPDATE
         SET
             renewal_at = $2,
             expires_at = $3,
             paused = $4,
             error_code = NULL,
             last_attempt = NULL",
        &[&a.channel_id, &renewal, &head.expires_at, &paused],
    )
    .await?;

    if plan.action == "publish" {
        if a.snapshot.policy.github
            && tx
                .query_opt(
                    "SELECT FROM release_effects
                     WHERE plan_id = $1 AND name = 'github.publish' AND state = 'confirmed'",
                    &[&plan.id],
                )
                .await?
                .is_none()
        {
            return Err(invalid());
        }

        tx.execute(
            "UPDATE release_descriptions SET published_at = clock_timestamp()
             WHERE id = $1 AND published_at IS NULL",
            &[&a.id],
        )
        .await?;

        tx.execute(
            "UPDATE release_indexes SET published_at = clock_timestamp()
             WHERE project_id = $1 AND digest = $2",
            &[&a.project_id, &index.sha256],
        )
        .await?;

        tx.execute(
            "INSERT INTO published_objects (project_id, channel_id, release_id, object_id, name)
             SELECT project_id, $2::uuid, $1::uuid, object_id, name FROM build_files
             WHERE plan_id = $1 AND attempt = $3
             UNION ALL
             SELECT project_id, $2, $1, object_id, name FROM release_patches
             WHERE plan_id = $1",
            &[&a.id, &a.channel_id, &plan.attempt],
        )
        .await?;
    }

    tx.execute(
        "INSERT INTO audit_events (actor_id, organization_id, action, target_id, details)
         SELECT approved_by, $2, $3, id, $4 FROM release_plans
         WHERE id = $1",
        &[
            &plan.id,
            &a.org_id,
            &format!("release.{}", plan.action),
            &json!({
                "release": a.id,
                "channel": a.channel_id,
                "epoch": p.epoch,
                "sequence": head.sequence,
                "digest": index.sha256
            }),
        ],
    )
    .await?;

    tx.execute(
        "UPDATE release_plans SET state = 'published', published_at = clock_timestamp()
         WHERE id = $1",
        &[&plan.id],
    )
    .await?;

    Ok(())
}

pub async fn advance(w: &Worker, lease: &Lease) -> Result<()> {
    let plan = {
        let mut db = w.db.get().await?;
        let tx = db.transaction().await?;
        let p = runner::lock(&tx, lease).await?;
        tx.commit().await?;

        p
    };

    if plan.action == "publish" && matches!(plan.state.as_str(), "preparing" | "activating") {
        check_files(w, &plan).await?;
    }

    if plan.state == "distributing"
        && ((plan.action == "publish"
            && !round::completed(&**w.db.get().await?, plan.id, "prepare").await?)
            || !targets::stage(w, lease, &plan).await?)
    {
        return lease.finish(&**w.db.get().await?, Outcome::Wait(5)).await;
    }

    if plan.a.snapshot.policy.github
        && plan.action == "publish"
        && matches!(plan.state.as_str(), "distributing" | "releasing")
    {
        super::github::execute(w, lease, &plan, plan.state == "distributing").await?;
    }

    let packages = if plan.state == "preparing" {
        targets::inspect(w, &plan).await?
    } else {
        vec![]
    };

    let deltas = if plan.action == "publish" && plan.state == "preparing" {
        super::delta::derive(w, &plan).await?
    } else {
        vec![]
    };

    let result = transition(w, lease, &plan, &deltas, &packages).await;

    if result.is_err() {
        for d in deltas {
            let _ = d.storage.abort(&w.db).await;
        }
    }

    result
}

async fn transition(
    w: &Worker,
    lease: &Lease,
    plan: &Plan,
    deltas: &[super::delta::Derived],
    packages: &[Package],
) -> Result<()> {
    let mut db = w.db.get().await?;
    let tx = db.transaction().await?;
    let locked = runner::lock(&tx, lease).await?;
    if locked.state != plan.state || locked.attempt != plan.attempt {
        return Err(plans::revoked());
    }

    let mut result = Outcome::Wait(1);

    match plan.state.as_str() {
        "preparing" => {
            freeze(w, &tx, plan, deltas, packages).await?;

            if plan.action == "publish" && round::external(&plan.a) {
                round::sign_head(&tx, plan, "prepare").await?;
                state(&tx, plan, "distributing").await?;
            } else if !targets::names(&plan.a).is_empty() {
                state(&tx, plan, "distributing").await?;
            } else {
                round::sign_head(&tx, plan, &plan.action).await?;
                state(&tx, plan, "signing").await?;
            }
        }

        "distributing" => {
            if plan.action == "publish" && !round::completed(&*tx, plan.id, "prepare").await? {
                return Err(invalid());
            }

            state(&tx, plan, "releasing").await?;
        }

        "releasing" => {
            round::sign_head(&tx, plan, &plan.action).await?;
            state(&tx, plan, "signing").await?;
        }

        "signing" => {
            if round::completed(&*tx, plan.id, &plan.action).await? {
                state(&tx, plan, "activating").await?;
            } else {
                result = Outcome::Wait(5)
            }
        }

        "activating" => {
            activate(&tx, plan).await?;
            super::follow::queue(&tx, &w.config.worker, plan).await?;
            result = Outcome::Done;
        }
        _ => return Err(invalid()),
    }

    lease.finish(&*tx, result).await?;
    tx.commit().await?;
    Ok(())
}
