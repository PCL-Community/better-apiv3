use crate::{
    http::ApiError,
    storage::{Object, Store},
};
use deadpool_postgres::Pool;
use serde::Serialize;
use uuid::Uuid;

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub applied: bool,
    pub snapshots: Vec<Uuid>,
    pub nightlies: Vec<Uuid>,
    pub grace_period: Vec<Uuid>,
    pub candidates: Vec<Object>,
    pub deleted: Vec<Uuid>,
    pub failed: Vec<Uuid>,
}

pub async fn run(pool: &Pool, store: &Store, apply: bool) -> Result<Report, ApiError> {
    let mut report = Report {
        applied: apply,
        ..Default::default()
    };

    {
        let mut c = pool.get().await?;
        let tx = c.transaction().await?;
        tx.execute("SELECT pg_advisory_xact_lock(428952170486324)", &[])
            .await?;

        tx.query(
            "SELECT id FROM projects
             WHERE id IN (
                 SELECT project_id FROM expired_snapshots
                 UNION
                 SELECT project_id FROM expired_nightlies
             )
             ORDER BY id
             FOR NO KEY UPDATE",
            &[],
        )
        .await?;

        let mut detached = vec![];

        for row in tx
            .query(
                "SELECT s.id, s.project_id
                 FROM repository_snapshots s
                 JOIN expired_snapshots x ON x.id = s.id
                 ORDER BY s.id
                 LIMIT 100
                 FOR UPDATE OF s",
                &[],
            )
            .await?
        {
            let id: Uuid = row.get(0);
            let project: Uuid = row.get(1);

            let refs = tx
                .query(
                    "DELETE FROM object_refs
                     WHERE project_id = $1 AND ref_key LIKE $2
                     RETURNING object_id",
                    &[&project, &format!("repository:{id}:%")],
                )
                .await?;

            detached.extend(refs.iter().map(|r| r.get::<_, Uuid>(0)));

            tx.execute(
                "DELETE FROM repository_snapshots WHERE id = $1 AND NOT is_current",
                &[&id],
            )
            .await?;

            report.snapshots.push(id)
        }

        if !report.snapshots.is_empty() {
            tx.execute(
                "DELETE FROM repository_packages p
                 WHERE object_id = ANY($1)
                   AND NOT EXISTS (
                       SELECT FROM repository_snapshot_packages s
                       WHERE (s.project_id, s.format, s.path) = (p.project_id, p.format, p.path)
                   )",
                &[&detached],
            )
            .await?;
        }

        for row in tx
            .query(
                "SELECT p.id, p.project_id
                 FROM release_plans p
                 JOIN expired_nightlies x ON x.id = p.id
                 ORDER BY p.id
                 LIMIT 100
                 FOR UPDATE OF p",
                &[],
            )
            .await?
        {
            let id: Uuid = row.get(0);
            let project: Uuid = row.get(1);

            if tx
                .execute(
                    "UPDATE release_plans p
                     SET retained = false
                     WHERE id = $1
                       AND retained
                       AND EXISTS (SELECT FROM expired_nightlies WHERE id = $1)",
                    &[&id],
                )
                .await?
                != 1
            {
                continue;
            }

            tx.execute(
                "DELETE FROM published_objects WHERE project_id = $1 AND release_id = $2",
                &[&project, &id],
            )
            .await?;

            tx.execute("DELETE FROM build_files WHERE plan_id = $1", &[&id])
                .await?;
            tx.execute("DELETE FROM release_patches WHERE plan_id = $1", &[&id])
                .await?;

            let refs = tx
                .query(
                    "DELETE FROM object_refs
                     WHERE project_id = $1
                       AND (ref_key LIKE $2 OR ref_key LIKE $3 OR ref_key LIKE $4)
                     RETURNING object_id",
                    &[
                        &project,
                        &format!("build:{id}:%"),
                        &format!("mirror:{id}:%"),
                        &format!("patch:{id}:%"),
                    ],
                )
                .await?;

            detached.extend(refs.iter().map(|r| r.get::<_, Uuid>(0)));
            report.nightlies.push(id);
        }

        report.grace_period = tx
            .query(
                "SELECT id FROM unreferenced_objects WHERE id = ANY($1) ORDER BY id",
                &[&detached],
            )
            .await?
            .iter()
            .map(|r| r.get(0))
            .collect();

        if apply {
            tx.batch_execute(
                "DELETE FROM oauth_pending WHERE expires_at <= now();
                 DELETE FROM passkey_challenges WHERE expires_at <= now();
                 DELETE FROM sudo_grants WHERE expires_at <= now();
                 DELETE FROM passkey_enrollments WHERE expires_at <= now();
                 DELETE FROM sessions WHERE expires_at <= now();
                 DELETE FROM worker_health WHERE last_dispatch < now() - interval '2 days';
                 DELETE FROM release_proposals WHERE expires_at <= now();",
            )
            .await?;

            tx.commit().await?;
        } else {
            tx.rollback().await?;
        }
    }

    report.candidates = store.candidates(pool).await?;

    if apply {
        for object in &report.candidates {
            match store.collect(pool, object.id).await {
                Ok(true) => report.deleted.push(object.id),
                Ok(false) => (),
                Err(_) => report.failed.push(object.id),
            }
        }
    }

    Ok(report)
}
