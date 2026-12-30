use crate::{
    config::WorkerConfig,
    jobs::{self, Priority, Task},
    release::{Result, conflict, missing, settings},
};
use deadpool_postgres::Pool;
use serde_json::json;
use tokio_postgres::Transaction;
use uuid::Uuid;

async fn schedule(
    tx: &Transaction<'_>,
    cfg: &WorkerConfig,
    project: Uuid,
    release: Uuid,
    actor: Option<Uuid>,
) -> Result<Uuid> {
    let record = tx
        .query_opt(
            "SELECT
                 h.channel_id, m.paused, m.expires_at > clock_timestamp(),
                 (
                     m.renewal_at <= clock_timestamp()
                       AND (
                           m.last_attempt IS NULL
                             OR m.last_attempt < clock_timestamp() - interval '5 minutes'
                       )
                 ),
                 h.epoch = (cp.settings->>'epoch')::bigint
                   AND h.policy_version = (cp.settings->>'policyVersion')::bigint
             FROM channel_heads h
             JOIN channel_maintenance m ON m.channel_id = h.channel_id
             JOIN channel_policies cp ON cp.channel_id = h.channel_id
             WHERE h.project_id = $1 AND h.release_id = $2 AND cp.enabled
             FOR UPDATE OF m",
            &[&project, &release],
        )
        .await?
        .ok_or_else(missing)?;
    let channel: Uuid = record.get(0);
    let paused = record.get::<_, bool>(1);

    if !record.get::<_, bool>(2) {
        return Err(conflict("HEAD_EXPIRED", "频道声明已过期，请重新发布"));
    }

    if !record.get::<_, bool>(4) {
        return Err(conflict(
            "SIGNING_POLICY_CHANGED",
            "签名策略已更换，请重新发布",
        ));
    }

    if (actor.is_none() && !record.get::<_, bool>(3)) || (actor.is_some() && paused) {
        return Err(settings::blocked());
    }

    settings::editable(tx, project, Some(channel)).await?;
    let id = Uuid::new_v4();

    let action = if paused || actor.is_some() {
        "pause"
    } else {
        "renew"
    };

    let job = jobs::enqueue(
        tx,
        cfg,
        Task {
            project,
            kind: "publication",
            key: &id.to_string(),
            priority: Priority::Maintenance,
            payload: json!({"plan": id}),
            bytes: 0,
        },
    )
    .await?;

    tx.execute(
        "INSERT INTO release_plans (
             id, project_id, channel_id, release_id, state, action, approval, approved_by,
             policy_revision, source_revision, config, commit_sha,
             scheduled, repository_id, job_id
         )
         SELECT
             $2, project_id, channel_id, release_id, 'preparing', $3, approval, $4,
             policy_revision, source_revision, config, commit_sha,
             scheduled, repository_id, $5
         FROM release_plans
         WHERE id = $1",
        &[&release, &id, &action, &actor, &job],
    )
    .await?;

    tx.execute(
        "UPDATE channel_maintenance SET last_attempt = clock_timestamp(), error_code = NULL
         WHERE channel_id = $1",
        &[&channel],
    )
    .await?;

    Ok(id)
}

pub async fn pause(
    tx: &Transaction<'_>,
    cfg: &WorkerConfig,
    project: Uuid,
    release: Uuid,
    revision: i64,
    actor: Uuid,
) -> Result<Uuid> {
    if tx
        .query_opt(
            "SELECT FROM release_plans
             WHERE id = $1
               AND project_id = $2
               AND revision = $3
               AND state = 'published'
               AND action = 'publish'
             FOR UPDATE",
            &[&release, &project, &revision],
        )
        .await?
        .is_none()
    {
        return Err(conflict("ROW_VERSION_CONFLICT", "版本状态已变化，请刷新"));
    }

    schedule(tx, cfg, project, release, Some(actor)).await
}

pub async fn due(pool: &Pool, cfg: &WorkerConfig) -> Result<usize> {
    let mut db = pool.get().await?;
    let list = db
        .query(
            "SELECT h.project_id, h.release_id, h.channel_id FROM channel_maintenance m
             JOIN channel_heads h ON h.channel_id = m.channel_id
             JOIN channel_policies cp ON cp.channel_id = m.channel_id
             WHERE cp.enabled
               AND m.renewal_at <= clock_timestamp()
               AND m.error_code IS DISTINCT FROM 'HEAD_EXPIRED'
               AND (
                   m.last_attempt IS NULL
                     OR m.last_attempt < clock_timestamp() - interval '5 minutes'
               )
               AND NOT EXISTS (
                   SELECT FROM release_plans p
                   WHERE p.channel_id = m.channel_id
                     AND p.state NOT IN ('failed', 'published', 'cancelled')
               )
             ORDER BY m.renewal_at LIMIT 20",
            &[],
        )
        .await?;

    let mut total = 0;
    for r in list {
        let project: Uuid = r.get(0);
        let tx = db.transaction().await?;
        if tx
            .query_opt(
                "SELECT FROM projects WHERE id = $1 FOR NO KEY UPDATE SKIP LOCKED",
                &[&project],
            )
            .await?
            .is_none()
        {
            continue;
        }

        match schedule(&tx, cfg, project, r.get(1), None).await {
            Ok(_) => total += 1,
            Err(e) if matches!(e.code(), "HEAD_EXPIRED" | "SIGNING_POLICY_CHANGED") => {
                tx.execute(
                    "UPDATE channel_maintenance
                     SET error_code = $2, last_attempt = clock_timestamp()
                     WHERE channel_id = $1",
                    &[&r.get::<_, Uuid>(2), &e.code()],
                )
                .await?;
            }
            Err(e) if e.status().is_server_error() => return Err(e),
            Err(_) => continue,
        }

        tx.commit().await?;
    }

    Ok(total)
}
