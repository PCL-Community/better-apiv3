use super::{
    Result, approval, conflict, decode, files, github::Git, invalid, missing, model::Approval,
    plans, settings, unavailable,
};
use crate::{
    config::WorkerConfig,
    http::ApiError,
    jobs::{self, Lease, Outcome, Priority, Task},
    mirrors,
    worker::Worker,
};
use chrono::Utc;
use serde_json::json;
use tokio_postgres::Transaction;
use uuid::Uuid;

pub struct Plan {
    pub id: Uuid,
    pub a: Approval,
    pub raw: Vec<u8>,
    pub attempt: i32,
    pub state: String,
    pub action: String,
    pub run: Option<i64>,
}

pub async fn lock(tx: &Transaction<'_>, lease: &Lease) -> Result<Plan> {
    let id: Uuid = decode(lease.payload["plan"].clone())?;
    tx.query_one(
        "SELECT id FROM projects WHERE id = $1 FOR NO KEY UPDATE",
        &[&lease.project],
    )
    .await?;

    let row = tx
        .query_opt(
            "SELECT p.approval, p.state, p.attempt, b.run_id, p.action FROM release_plans p
             LEFT JOIN build_attempts b ON p.id = b.plan_id AND p.attempt = b.attempt
             WHERE p.id = $1 AND p.project_id = $2 AND p.job_id = $3
             FOR UPDATE OF p",
            &[&id, &lease.project, &lease.id],
        )
        .await?
        .ok_or_else(missing)?;

    lease.check(tx).await?;
    let a = plans::authorized(tx, id).await?;

    Ok(Plan {
        id,
        a,
        raw: row.get(0),
        state: row.get(1),
        attempt: row.get(2),
        run: row.get(3),
        action: row.get(4),
    })
}

pub async fn execute(w: &Worker, lease: &Lease) -> Result<()> {
    let cfg = &w.config.worker;
    let Some(git) = w.git.as_ref() else {
        return failed(w, lease, unavailable()).await;
    };

    let result = match lease.kind.as_str() {
        "publication" => crate::publication::publish::advance(w, lease).await,
        "nightly" => plans::nightly(&w.db, cfg, git, lease).await,
        "cancel_build" => cancel_run(w, git, lease).await,
        _ => advance(w, git, lease).await,
    };

    if let Err(e) = result {
        failed(w, lease, e).await?
    }

    Ok(())
}

pub async fn failed(w: &Worker, lease: &Lease, e: ApiError) -> Result<()> {
    let code = e.code();
    let mut db = w.db.get().await?;
    let tx = db.transaction().await?;

    tx.query_one(
        "SELECT id FROM projects WHERE id = $1 FOR NO KEY UPDATE",
        &[&lease.project],
    )
    .await?;
    lease.check(&tx).await?;

    let retry = (e.status().is_server_error()
        || e.status() == 429
        || matches!(
            code,
            "PLAN_IN_PROGRESS" | "BASELINE_ROTATING" | "BASELINE_UNAVAILABLE"
        ))
        && lease.attempt < w.config.worker.max_attempts;

    let mut uncertain = matches!(
        code,
        "AMBIGUOUS_RUN" | "DISPATCH_UNCERTAIN" | "RELEASE_UNCERTAIN"
    );

    if lease.kind == "nightly" {
        let channel: Uuid = decode(lease.payload["channel"].clone())?;
        let revision: i64 = decode(lease.payload["revision"].clone())?;

        tx.execute(
            "UPDATE channel_policies SET schedule_error = $2
             WHERE channel_id = $1 AND revision = $3",
            &[&channel, &code, &revision],
        )
        .await?;
    } else if !retry && lease.kind != "cancel_build" {
        let row = tx
            .query_opt(
                "SELECT id, state, channel_id, action FROM release_plans
                 WHERE job_id = $1 AND state NOT IN ('published', 'cancelled')
                 FOR UPDATE",
                &[&lease.id],
            )
            .await?;

        if let Some(row) = row {
            if row.get::<_, &str>(3) != "publish" {
                tx.execute(
                    "UPDATE channel_maintenance SET error_code = $2 WHERE channel_id = $1",
                    &[&row.get::<_, Uuid>(2), &code],
                )
                .await?;
            }

            uncertain |= row.get::<_, &str>(1) == "dispatching"
                && !matches!(code, "GITHUB_REQUEST_REJECTED" | "GITHUB_REPOSITORY_ACCESS");

            let status = if uncertain { "uncertain" } else { "failed" };
            tx.execute(
                "UPDATE release_plans SET failure_stage = state, state = $2, error_code = $3
                 WHERE job_id = $1",
                &[&lease.id, &status, &code],
            )
            .await?;
        }
    }

    lease
        .finish(
            &*tx,
            if retry {
                Outcome::Retry(code)
            } else if uncertain {
                Outcome::Uncertain(code)
            } else {
                Outcome::Failed(code)
            },
        )
        .await?;

    tx.commit().await?;
    Ok(())
}

async fn advance(w: &Worker, git: &Git, lease: &Lease) -> Result<()> {
    let plan = {
        let mut db = w.db.get().await?;
        let tx = db.transaction().await?;
        let plan = lock(&tx, lease).await?;
        tx.commit().await?;

        plan
    };

    let a = &plan.a;
    let source = &a.snapshot.source;
    let title = a.run_title(plan.attempt);

    match plan.state.as_str() {
        "queued" => {
            git.verify_workflows(source, &a.commit).await?;
            if a.snapshot.policy.github {
                let repo = git
                    .request(
                        source,
                        super::github::Purpose::Release,
                        reqwest::Method::GET,
                        "",
                        None,
                    )
                    .await?;

                if repo["id"] != source.repository_id {
                    return Err(conflict(
                        "GITHUB_RELEASE_ACCESS",
                        "请检查发布 App 的仓库权限",
                    ));
                }
            }

            if git.head(source).await? != a.commit {
                return Err(conflict(
                    "UNEXPECTED_COMMIT",
                    "受保护分支已经更新，请重新确认发布",
                ));
            }

            {
                let mut c = w.db.get().await?;
                let tx = c.transaction().await?;
                let active = lock(&tx, lease).await?;
                if active.state != "queued" {
                    return Err(missing());
                }

                tx.execute(
                    "UPDATE release_plans SET state = 'dispatching' WHERE id = $1",
                    &[&a.id],
                )
                .await?;

                tx.execute(
                    "UPDATE build_attempts SET dispatched_at = clock_timestamp()
                     WHERE plan_id = $1 AND attempt = $2",
                    &[&a.id, &plan.attempt],
                )
                .await?;

                tx.commit().await?;
            }

            let run = git
                .dispatch(source, &a.workflow, &a.inputs(plan.attempt, &plan.raw))
                .await?;
            record_run(w, lease, run).await
        }
        "dispatching" => {
            let found = git
                .find(source, &a.workflow, &title, Some(&a.commit))
                .await?;
            if let Some(run) = found {
                return record_run(w, lease, run).await;
            }

            let recent: bool =
                w.db.get()
                    .await?
                    .query_one(
                        "SELECT dispatched_at > clock_timestamp() - interval '3 minutes'
                         FROM build_attempts
                         WHERE plan_id = $1 AND attempt = $2",
                        &[&a.id, &plan.attempt],
                    )
                    .await?
                    .get(0);

            if !recent {
                return Err(conflict(
                    "DISPATCH_UNCERTAIN",
                    "未找到唯一对应的构建，请先核实运行记录",
                ));
            }

            lease.finish(&**w.db.get().await?, Outcome::Wait(5)).await
        }
        "building" => {
            let run = git.run(source, plan.run.ok_or_else(missing)?).await?;
            if !run.matches(source, &a.workflow, &title, Some(&a.commit)) {
                return Err(conflict("UNEXPECTED_RUN", "构建来源或运行次数与计划不符"));
            }
            if run.status != "completed" {
                return lease.finish(&**w.db.get().await?, Outcome::Wait(10)).await;
            }

            let mut db = w.db.get().await?;
            let tx = db.transaction().await?;
            let plan = lock(&tx, lease).await?;

            tx.execute(
                "UPDATE build_attempts
                 SET completed_at = clock_timestamp(), conclusion = $3, run_number = $4
                 WHERE plan_id = $1 AND attempt = $2",
                &[&a.id, &plan.attempt, &run.conclusion, &run.run_number],
            )
            .await?;

            if run.conclusion.as_deref() != Some("success") {
                tx.execute(
                    "UPDATE release_plans
                     SET
                         state = 'failed',
                         error_code = 'BUILD_FAILED',
                         failure_stage = 'building'
                     WHERE id = $1",
                    &[&a.id],
                )
                .await?;

                lease.finish(&*tx, Outcome::Failed("BUILD_FAILED")).await?;
            } else {
                let saved = files::load(&*tx, a.id, plan.attempt).await?;
                files::complete(a, &saved)?;
                let mut required = false;

                if a.snapshot.policy.mirrors {
                    let targets = tx
                        .query(
                            "SELECT id, required FROM mirrors
                             WHERE project_id = $1 AND enabled
                             ORDER BY required DESC, priority",
                            &[&a.project_id],
                        )
                        .await?;

                    for f in saved
                        .iter()
                        .filter(|f| f.meta.target.is_some() || f.meta.installer_for.is_some())
                    {
                        f.object
                            .attach(
                                &tx,
                                &format!("mirror:{}:{}:{}", a.id, plan.attempt, f.meta.name),
                            )
                            .await?;

                        for r in &targets {
                            let must: bool = r.get(1);

                            let result = mirrors::schedule(
                                &tx,
                                &w.config.worker,
                                a.project_id,
                                r.get(0),
                                &f.object,
                                false,
                            )
                            .await;

                            if let Err(err) = result
                                && (must || err.code() != "JOB_QUOTA")
                            {
                                return Err(err);
                            }

                            required |= must;
                        }
                    }
                }

                if required {
                    tx.execute(
                        "UPDATE release_plans SET state = 'mirroring' WHERE id = $1",
                        &[&a.id],
                    )
                    .await?;

                    lease.finish(&*tx, Outcome::Wait(2)).await?;
                } else {
                    built(&tx, &w.config.worker, lease, &plan).await?;
                }
            }

            tx.commit().await?;
            Ok(())
        }
        "mirroring" => {
            let mut db = w.db.get().await?;
            let tx = db.transaction().await?;
            let plan = lock(&tx, lease).await?;
            let saved = files::load(&*tx, a.id, plan.attempt).await?;
            let mut waiting = false;

            for f in saved
                .iter()
                .filter(|f| f.meta.target.is_some() || f.meta.installer_for.is_some())
            {
                if let Err(e) = mirrors::available(&*tx, &f.object).await {
                    if e.code() != "MIRROR_NOT_READY" {
                        return Err(e);
                    }

                    if tx
                        .query_opt(
                            "SELECT FROM mirror_files f
                             JOIN mirrors m ON m.id = f.mirror_id
                             JOIN jobs j ON f.job_id = j.id
                             WHERE f.object_id = $1
                               AND m.required
                               AND j.state IN ('failed', 'cancelled')
                             LIMIT 1",
                            &[&f.object.id],
                        )
                        .await?
                        .is_some()
                    {
                        return Err(e);
                    }

                    waiting = true;
                }
            }

            if waiting {
                lease.finish(&*tx, Outcome::Wait(5)).await?
            } else {
                built(&tx, &w.config.worker, lease, &plan).await?
            }

            tx.commit().await?;
            Ok(())
        }
        _ => Err(missing()),
    }
}

async fn record_run(w: &Worker, lease: &Lease, run: i64) -> Result<()> {
    let mut c = w.db.get().await?;
    let tx = c.transaction().await?;
    let plan = lock(&tx, lease).await?;
    if plan.state != "dispatching" || plan.run.is_some() {
        return Err(missing());
    }

    if tx
        .query_opt("SELECT FROM build_attempts WHERE run_id = $1", &[&run])
        .await?
        .is_some()
    {
        return Err(conflict("AMBIGUOUS_RUN", "此工作流运行已关联其他构建"));
    }

    tx.execute(
        "UPDATE build_attempts SET run_id = $3 WHERE plan_id = $1 AND attempt = $2",
        &[&plan.id, &plan.attempt, &run],
    )
    .await?;

    tx.execute(
        "UPDATE release_plans SET state = 'building' WHERE id = $1",
        &[&plan.id],
    )
    .await?;

    lease.finish(&*tx, Outcome::Wait(5)).await?;
    tx.commit().await?;
    Ok(())
}

async fn built(tx: &Transaction<'_>, cfg: &WorkerConfig, lease: &Lease, plan: &Plan) -> Result<()> {
    lease.finish(tx, Outcome::Done).await?;

    let job = jobs::enqueue(
        tx,
        cfg,
        Task {
            project: lease.project,
            kind: "publication",
            key: &format!("{}:{}", plan.id, plan.attempt),
            priority: Priority::Release,
            payload: json!({"plan": plan.id}),
            bytes: 0,
        },
    )
    .await?;

    tx.execute(
        "UPDATE release_plans SET state = 'preparing', job_id = $2 WHERE id = $1",
        &[&plan.id, &job],
    )
    .await?;

    Ok(())
}

async fn cancel_run(w: &Worker, git: &Git, lease: &Lease) -> Result<()> {
    let plan: Uuid = decode(lease.payload["plan"].clone())?;
    let attempt: i32 = decode(lease.payload["attempt"].clone())?;

    let r =
        w.db.get()
            .await?
            .query_one(
                "SELECT p.approval, b.run_id FROM release_plans p
                 JOIN build_attempts b ON p.id = b.plan_id
                 WHERE p.id = $1 AND b.attempt = $2 AND p.state = 'cancelled'",
                &[&plan, &attempt],
            )
            .await?;
    let a = approval(r.get(0))?;

    let source = &a.snapshot.source;
    let title = a.run_title(attempt);

    let id = match r.get::<_, Option<i64>>(1) {
        Some(id) => id,
        None => git
            .find(source, &a.workflow, &title, Some(&a.commit))
            .await?
            .ok_or_else(|| ApiError::new(503, "RUN_RECOVERY_PENDING", "等待构建编号"))?,
    };

    let run = git.run(source, id).await?;
    if !run.matches(source, &a.workflow, &title, Some(&a.commit)) {
        return Err(missing());
    }

    if run.status != "completed" {
        git.cancel(source, id).await?
    }

    lease.finish(&**w.db.get().await?, Outcome::Done).await
}

pub async fn command(
    tx: &Transaction<'_>,
    cfg: &WorkerConfig,
    project: Uuid,
    id: Uuid,
    revision: i64,
    action: &str,
) -> Result<()> {
    let r = tx
        .query_opt(
            "SELECT state, job_id, channel_id, attempt, failure_stage, approval
             FROM release_plans
             WHERE project_id = $1 AND id = $2 AND revision = $3 AND retained
             FOR UPDATE",
            &[&project, &id, &revision],
        )
        .await?
        .ok_or_else(|| conflict("ROW_VERSION_CONFLICT", "发布进度已变化，请刷新"))?;
    let state: &str = r.get(0);
    let job: Uuid = r.get(1);
    let channel: Uuid = r.get(2);
    let attempt: i32 = r.get(3);
    let stage = r.get::<_, Option<&str>>(4).unwrap_or(state);
    let invalid_state = || conflict("JOB_NOT_CANCELLABLE", "此阶段无法取消或重试");
    if action == "retry-follow-ups" && state == "published" {
        return crate::publication::follow::retry(tx, cfg, project, id).await;
    }

    if action == "cancel" {
        if !matches!(
            stage,
            "queued" | "dispatching" | "building" | "mirroring" | "preparing"
        ) || matches!(state, "cancelled" | "published")
            || tx
                .query_opt(
                    "SELECT FROM release_effects
                     WHERE plan_id = $1 AND name IN ('publish', 'sign', 'prepare')",
                    &[&id],
                )
                .await?
                .is_some()
        {
            return Err(invalid_state());
        }

        jobs::cancel(tx, project, job).await?;
        tx.execute(
            "UPDATE release_plans
             SET state = 'cancelled', failure_stage = NULL, error_code = NULL
             WHERE id = $1",
            &[&id],
        )
        .await?;

        if matches!(stage, "dispatching" | "building") {
            jobs::enqueue(
                tx,
                cfg,
                Task {
                    project,
                    kind: "cancel_build",
                    key: &format!("{id}:{attempt}"),
                    priority: Priority::Release,
                    payload: json!({"plan": id, "attempt": attempt}),
                    bytes: 0,
                },
            )
            .await?;
        }

        release_files(tx, project, id, attempt).await?;
        return Ok(());
    }

    if !matches!(action, "retry" | "recover") {
        return Err(invalid("action"));
    }
    if (state == "uncertain") != (action == "recover") || !matches!(state, "failed" | "uncertain") {
        return Err(invalid_state());
    }

    let a = plans::authorized(tx, id).await?;
    if a.id == id && a.expires_at <= Utc::now() {
        return Err(plans::expired());
    }

    if state == "failed" {
        settings::editable(tx, project, Some(channel)).await?;
    }

    if matches!(stage, "building" | "queued" | "dispatching") && state == "failed" {
        let next = attempt.checked_add(1).ok_or_else(invalid_state)?;
        release_files(tx, project, id, attempt).await?;
        let job = plans::queue(tx, cfg, project, id, next).await?;

        tx.execute(
            "INSERT INTO build_attempts (plan_id, attempt) VALUES ($1, $2)",
            &[&id, &next],
        )
        .await?;

        tx.execute(
            "UPDATE release_plans
             SET
                 state = 'queued',
                 attempt = $2,
                 job_id = $3,
                 error_code = NULL,
                 failure_stage = NULL
             WHERE id = $1",
            &[&id, &next, &job],
        )
        .await?;
    } else {
        if stage == "mirroring" {
            for row in tx
                .query(
                    "SELECT j.id FROM mirror_files f
                     JOIN jobs j ON f.job_id = j.id
                     JOIN mirrors m ON f.mirror_id = m.id
                     JOIN build_files b ON b.object_id = f.object_id
                     WHERE b.plan_id = $1
                       AND b.attempt = $2
                       AND m.enabled
                       AND m.required
                       AND j.state IN ('failed', 'cancelled')",
                    &[&id, &attempt],
                )
                .await?
            {
                jobs::retry(tx, cfg, project, row.get(0)).await?;
            }
        }

        tx.execute(
            "UPDATE jobs SET state = 'failed' WHERE id = $1 AND state = 'uncertain'",
            &[&job],
        )
        .await?;
        if !jobs::retry(tx, cfg, project, job).await? {
            return Err(invalid_state());
        }

        tx.execute(
            "UPDATE release_plans SET state = $2, failure_stage = NULL, error_code = NULL
             WHERE id = $1",
            &[&id, &stage],
        )
        .await?;
    }

    Ok(())
}

pub async fn release_files(
    tx: &Transaction<'_>,
    project: Uuid,
    plan: Uuid,
    attempt: i32,
) -> Result<()> {
    tx.execute(
        "DELETE FROM object_refs WHERE project_id = $1 AND (ref_key LIKE $2 OR ref_key LIKE $3)",
        &[
            &project,
            &format!("build:{plan}:{attempt}:%"),
            &format!("mirror:{plan}:{attempt}:%"),
        ],
    )
    .await?;

    tx.execute(
        "DELETE FROM build_files WHERE plan_id = $1 AND attempt = $2",
        &[&plan, &attempt],
    )
    .await?;

    Ok(())
}
