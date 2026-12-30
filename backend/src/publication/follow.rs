use super::round::invalid;
use crate::{
    config::WorkerConfig,
    http::ApiError,
    jobs::{self, Lease, Outcome, Priority, Task},
    release::{self, Result, runner::Plan},
    worker::Worker,
};
use serde_json::json;
use tokio_postgres::Transaction;
use uuid::Uuid;

pub async fn queue(tx: &Transaction<'_>, cfg: &WorkerConfig, p: &Plan) -> Result<()> {
    if p.action != "publish" {
        return Ok(());
    }

    for name in p.a.snapshot.policy.follow_ups.keys() {
        let id = Uuid::new_v4();
        let job = jobs::enqueue(
            tx,
            cfg,
            Task {
                project: p.a.project_id,
                kind: "follow_up",
                key: &id.to_string(),
                priority: Priority::Maintenance,
                payload: json!({"plan": p.id, "step": id}),
                bytes: 0,
            },
        )
        .await?;

        tx.execute(
            "INSERT INTO release_follow_ups (id, plan_id, workflow, job_id, state)
             VALUES ($1, $2, $3, $4, 'queued')",
            &[&id, &p.id, name, &job],
        )
        .await?;
    }

    Ok(())
}

pub async fn retry(
    tx: &Transaction<'_>,
    cfg: &WorkerConfig,
    project: Uuid,
    id: Uuid,
) -> Result<()> {
    let items = tx
        .query(
            "SELECT f.id, f.job_id, f.state FROM release_follow_ups f
             JOIN release_plans p ON p.id = f.plan_id
             WHERE f.plan_id = $1
               AND p.project_id = $2
               AND p.state = 'published'
               AND f.state IN ('failed', 'uncertain')
             FOR UPDATE OF f",
            &[&id, &project],
        )
        .await?;
    if items.is_empty() {
        return Err(release::conflict("NO_FOLLOW_UP", "没有可重试的后续工作流"));
    }

    for row in items {
        let job: Uuid = row.get(1);
        let step: Uuid = row.get(0);

        if row.get::<_, &str>(2) == "failed" {
            tx.execute(
                "UPDATE release_follow_ups
                 SET
                     state = 'queued',
                     request_id = gen_random_uuid(),
                     run_id = NULL,
                     dispatched_at = NULL,
                     commit_sha = NULL
                 WHERE id = $1",
                &[&step],
            )
            .await?;
        } else {
            tx.execute(
                "UPDATE jobs SET state = 'failed' WHERE id = $1 AND state = 'uncertain'",
                &[&job],
            )
            .await?;

            tx.execute(
                "UPDATE release_follow_ups
                 SET state = CASE WHEN run_id IS NULL THEN 'dispatching' ELSE 'running' END
                 WHERE id = $1",
                &[&step],
            )
            .await?;
        }

        if !jobs::retry(tx, cfg, project, job).await? {
            return Err(invalid());
        }
    }

    Ok(())
}

pub async fn execute(w: &Worker, lease: &Lease) -> Result<()> {
    let result = advance(w, lease).await;
    let mut db = w.db.get().await?;
    let tx = db.transaction().await?;
    lease.check(&tx).await?;

    let outcome = match result {
        Ok(true) => {
            tx.execute(
                "UPDATE release_follow_ups SET state = 'succeeded' WHERE job_id = $1",
                &[&lease.id],
            )
            .await?;

            Outcome::Done
        }
        Ok(false) => Outcome::Wait(10),
        Err(e)
            if (e.status().is_server_error() || e.status() == 429)
                && lease.attempt < w.config.worker.max_attempts =>
        {
            Outcome::Retry(e.code())
        }
        Err(e) => {
            let dispatched = tx
                .query_one(
                    "SELECT dispatched_at IS NOT NULL FROM release_follow_ups WHERE job_id = $1",
                    &[&lease.id],
                )
                .await?
                .get::<_, bool>(0);

            let uncertain = dispatched
                && !matches!(
                    e.code(),
                    "FOLLOW_UP_FAILED" | "GITHUB_REQUEST_REJECTED" | "GITHUB_REPOSITORY_ACCESS"
                );

            let state = if uncertain { "uncertain" } else { "failed" };
            tx.execute(
                "UPDATE release_follow_ups SET state = $2 WHERE job_id = $1",
                &[&lease.id, &state],
            )
            .await?;

            if uncertain {
                Outcome::Uncertain(e.code())
            } else {
                Outcome::Failed(e.code())
            }
        }
    };

    lease.finish(&*tx, outcome).await?;
    tx.commit().await?;
    Ok(())
}

async fn advance(w: &Worker, lease: &Lease) -> Result<bool> {
    let git = w.git.as_ref().ok_or_else(release::unavailable)?;
    let row =
        w.db.get()
            .await?
            .query_one(
                "SELECT
                     f.workflow, f.request_id, f.run_id, f.dispatched_at IS NOT NULL, p.approval,
                     f.commit_sha
                 FROM release_follow_ups f
                 JOIN release_plans p ON p.id = f.plan_id
                 WHERE f.job_id = $1
                   AND p.state = 'published'
                   AND p.project_id = $2
                   AND f.state IN ('queued', 'dispatching', 'running')",
                &[&lease.id, &lease.project],
            )
            .await?;
    let workflow: &str = row.get(0);
    let request: Uuid = row.get(1);
    let a = release::approval(row.get(4))?;

    let source = &a.snapshot.source;
    let title = format!("apiv3-followup-{request}");

    let Some(id) = row.get::<_, Option<i64>>(2) else {
        let id = if row.get::<_, bool>(3) {
            git.find(source, workflow, &title, row.get(5))
                .await?
                .ok_or_else(|| ApiError::new(503, "RUN_RECOVERY_PENDING", "等待后续工作流编号"))?
        } else {
            let commit = git.head(source).await?;
            git.verify_workflows(source, &commit).await?;

            let mut inputs = json!(
                a.snapshot
                    .policy
                    .follow_ups
                    .get(workflow)
                    .ok_or_else(invalid)?
            );
            inputs["tag"] = json!(format!("v{}", a.version));
            inputs["apiv3_request"] = json!(request);

            {
                let mut db = w.db.get().await?;
                let tx = db.transaction().await?;
                lease.check(&tx).await?;

                if tx
                    .execute(
                        "UPDATE release_follow_ups
                         SET
                             state = 'dispatching',
                             dispatched_at = clock_timestamp(),
                             commit_sha = $2
                         WHERE job_id = $1 AND state = 'queued'",
                        &[&lease.id, &commit],
                    )
                    .await?
                    != 1
                {
                    return Err(invalid());
                }

                tx.commit().await?;
            }

            git.dispatch(source, workflow, &inputs).await?
        };

        let mut db = w.db.get().await?;
        let tx = db.transaction().await?;
        lease.check(&tx).await?;

        tx.execute(
            "UPDATE release_follow_ups SET state = 'running', run_id = $2 WHERE job_id = $1",
            &[&lease.id, &id],
        )
        .await?;

        tx.commit().await?;
        return Ok(false);
    };

    let run = git.run(source, id).await?;
    if !run.matches(source, workflow, &title, row.get(5)) {
        return Err(invalid());
    }
    if run.status != "completed" {
        return Ok(false);
    }
    if run.conclusion.as_deref() != Some("success") {
        return Err(release::conflict("FOLLOW_UP_FAILED", "后续工作流未成功"));
    }

    Ok(true)
}
