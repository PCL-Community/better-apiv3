use crate::{config::WorkerConfig, http::ApiError};
use deadpool_postgres::Pool;
use serde_json::Value;
use tokio_postgres::{GenericClient, Transaction};
use uuid::Uuid;

type Result<T> = std::result::Result<T, ApiError>;

#[derive(Clone, Copy)]
#[repr(i16)]
pub enum Priority {
    Release,
    Transfer,
    Maintenance,
}

pub struct Task<'a> {
    pub project: Uuid,
    pub kind: &'a str,
    pub key: &'a str,
    pub priority: Priority,
    pub payload: Value,
    pub bytes: i64,
}

async fn admit(
    tx: &Transaction<'_>,
    config: &WorkerConfig,
    project: Uuid,
    bytes: i64,
) -> Result<()> {
    let totals = tx
        .query_one(
            "SELECT count(*), coalesce(sum(bytes), 0)::bigint
             FROM jobs
             WHERE project_id = $1 AND state IN ('queued', 'retrying', 'running')",
            &[&project],
        )
        .await?;

    if totals.get::<_, i64>(0) >= config.max_pending_jobs
        || totals.get::<_, i64>(1).saturating_add(bytes) > config.max_pending_bytes
    {
        return Err(ApiError::new(429, "JOB_QUOTA", "项目排队任务过多，请稍后重试").retry(30));
    }

    Ok(())
}

pub async fn enqueue(tx: &Transaction<'_>, config: &WorkerConfig, task: Task<'_>) -> Result<Uuid> {
    let Task {
        project,
        kind,
        key,
        priority,
        payload,
        bytes,
    } = task;

    let org: Uuid = tx
        .query_one(
            "SELECT organization_id FROM projects WHERE id = $1 FOR NO KEY UPDATE",
            &[&project],
        )
        .await?
        .get(0);

    if let Some(row) = tx
        .query_opt(
            "SELECT id, payload = $4 AND bytes = $5
             FROM jobs
             WHERE project_id = $1 AND kind = $2 AND task_key = $3",
            &[&project, &kind, &key, &payload, &bytes],
        )
        .await?
    {
        if !row.get::<_, bool>(1) {
            return Err(ApiError::new(409, "JOB_CONFLICT", "任务参数已变化"));
        }
        return Ok(row.get(0));
    }

    admit(tx, config, project, bytes).await?;

    tx.execute(
        "INSERT INTO job_turns (organization_id) VALUES ($1) ON CONFLICT DO NOTHING",
        &[&org],
    )
    .await?;

    Ok(tx
        .query_one(
            "INSERT INTO jobs (
                 organization_id, project_id, kind, task_key,
                 priority, payload, bytes, max_attempts
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             RETURNING id",
            &[
                &org,
                &project,
                &kind,
                &key,
                &(priority as i16),
                &payload,
                &bytes,
                &config.max_attempts,
            ],
        )
        .await?
        .get(0))
}

#[derive(Clone, Debug)]
pub struct Lease {
    pub id: Uuid,
    pub project: Uuid,
    pub kind: String,
    pub payload: Value,
    pub generation: i64,
    pub attempt: i32,
    token: Uuid,
}

pub async fn recover(db: &impl GenericClient) -> Result<u64> {
    let overdue = db
        .query_one(
            "WITH overdue AS (
                 SELECT j.id, p.state AS stage
                 FROM jobs j
                 LEFT JOIN release_plans p ON j.id = p.job_id
                 WHERE j.state = 'running' AND j.lease_until <= clock_timestamp()
                 ORDER BY j.lease_until
                 LIMIT 100
                 FOR UPDATE OF j SKIP LOCKED
             ), recovered AS (
                 UPDATE jobs j
                 SET state = CASE
                         WHEN j.attempt < j.max_attempts THEN 'retrying'
                         WHEN o.stage IN ('dispatching', 'releasing', 'signing') THEN 'uncertain'
                         ELSE 'failed'
                     END,
                     lease = NULL,
                     lease_until = NULL,
                     error_code = 'LEASE_EXPIRED',
                     available_at = clock_timestamp()
                 FROM overdue o
                 WHERE j.id = o.id
                 RETURNING j.id, j.state
             ), interrupted_steps AS (
                 UPDATE release_follow_ups f
                 SET state = CASE
                     WHEN f.dispatched_at IS NULL THEN 'failed'
                     ELSE 'uncertain'
                 END
                 FROM recovered r
                 WHERE f.job_id = r.id AND r.state IN ('failed', 'uncertain')
             ), interrupted AS (
                 UPDATE release_plans p
                 SET state = r.state, failure_stage = p.state, error_code = 'LEASE_EXPIRED'
                 FROM recovered r
                 WHERE p.job_id = r.id AND r.state IN ('failed', 'uncertain')
                   AND p.state NOT IN ('cancelled', 'published', 'failed', 'uncertain')
             )
             SELECT count(*) FROM recovered",
            &[],
        )
        .await?;

    Ok(overdue.get::<_, i64>(0) as u64)
}

pub async fn claim(pool: &Pool, config: &WorkerConfig, worker: Uuid) -> Result<Option<Lease>> {
    let mut c = pool.get().await?;
    let tx = c.transaction().await?;

    let Some(org) = tx
        .query_opt(
            "SELECT organization_id
             FROM job_turns t
             WHERE EXISTS (
                 SELECT FROM jobs j
                 WHERE j.organization_id = t.organization_id
                   AND j.state IN ('queued', 'retrying')
                   AND available_at <= statement_timestamp()
             )
             ORDER BY last_slot, organization_id
             LIMIT 1
             FOR UPDATE SKIP LOCKED",
            &[],
        )
        .await?
    else {
        return Ok(None);
    };

    let org: Uuid = org.get(0);
    let token = Uuid::new_v4();

    let Some(row) = tx
        .query_opt(
            "WITH candidate AS (
                 SELECT id FROM jobs
                 WHERE organization_id = $1
                   AND state IN ('queued', 'retrying')
                   AND available_at <= statement_timestamp()
                 ORDER BY priority, available_at, created_at, id
                 LIMIT 1
                 FOR UPDATE SKIP LOCKED
             )
             UPDATE jobs
             SET state = 'running',
                 attempt = attempt + 1,
                 generation = generation + 1,
                 lease = $2,
                 lease_until = clock_timestamp() + make_interval(secs => $3::int),
                 progress = 0,
                 error_code = NULL
             WHERE id = (SELECT id FROM candidate)
             RETURNING id, project_id, kind, payload, generation, attempt",
            &[&org, &token, &config.lease_seconds],
        )
        .await?
    else {
        return Ok(None);
    };

    let lease = Lease {
        id: row.get(0),
        project: row.get(1),
        kind: row.get(2),
        payload: row.get(3),
        generation: row.get(4),
        attempt: row.get(5),
        token,
    };

    tx.execute(
        "INSERT INTO job_attempts (job_id, generation, worker_id) VALUES ($1, $2, $3)",
        &[&lease.id, &lease.generation, &worker],
    )
    .await?;

    tx.execute(
        "UPDATE job_turns
         SET last_slot = nextval('job_dispatch_order')
         WHERE organization_id = $1",
        &[&org],
    )
    .await?;

    tx.commit().await?;

    Ok(Some(lease))
}

pub enum Outcome {
    Done,
    Retry(&'static str),
    Failed(&'static str),
    Uncertain(&'static str),
    Wait(i32),
}

fn lost() -> ApiError {
    ApiError::new(409, "LEASE_LOST", "任务已取消或已由其他工作进程接管")
}

impl Lease {
    pub async fn heartbeat(&self, db: &impl GenericClient, config: &WorkerConfig) -> Result<()> {
        let n = db
            .execute(
                "UPDATE jobs
                 SET lease_until = clock_timestamp() + make_interval(secs => $4::int)
                 WHERE id = $1
                   AND lease = $2
                   AND generation = $3
                   AND lease_until > clock_timestamp()",
                &[
                    &self.id,
                    &self.token,
                    &self.generation,
                    &config.lease_seconds,
                ],
            )
            .await?;

        if n == 0 {
            return Err(lost());
        }

        Ok(())
    }

    pub async fn progress(&self, db: &impl GenericClient, percent: i16) -> Result<()> {
        let n = db
            .execute(
                "UPDATE jobs
                 SET progress = greatest(progress, $4)
                 WHERE id = $1
                   AND lease = $2
                   AND generation = $3
                   AND lease_until > clock_timestamp()",
                &[
                    &self.id,
                    &self.token,
                    &self.generation,
                    &percent.clamp(0, 99),
                ],
            )
            .await?;

        if n == 0 {
            return Err(lost());
        }

        Ok(())
    }

    pub async fn check(&self, tx: &Transaction<'_>) -> Result<()> {
        tx.query_opt(
            "SELECT id
             FROM jobs
             WHERE id = $1 AND lease = $2 AND generation = $3 AND lease_until > clock_timestamp()
             FOR UPDATE",
            &[&self.id, &self.token, &self.generation],
        )
        .await?
        .ok_or_else(lost)?;

        Ok(())
    }

    pub async fn finish(&self, db: &impl GenericClient, outcome: Outcome) -> Result<()> {
        let (target, error, delay) = match outcome {
            Outcome::Done => ("succeeded", None, 0),
            Outcome::Retry(code) => (
                "retrying",
                Some(code),
                2i32.pow(self.attempt.clamp(1, 9) as u32),
            ),
            Outcome::Failed(code) => ("failed", Some(code), 0),
            Outcome::Uncertain(code) => ("uncertain", Some(code), 0),
            Outcome::Wait(seconds) => ("queued", None, seconds.max(1)),
        };

        let n = db
            .execute(
                "UPDATE jobs
                 SET state = CASE
                         WHEN $4 = 'retrying' AND attempt >= max_attempts THEN 'failed'
                         ELSE $4
                     END,
                     error_code = $5,
                     lease = NULL,
                     lease_until = NULL,
                     available_at = clock_timestamp() + make_interval(secs => $6::int),
                     attempt = CASE WHEN $4 = 'queued' THEN attempt - 1 ELSE attempt END,
                     progress = CASE WHEN $4 = 'succeeded' THEN 100 ELSE progress END
                 WHERE id = $1 AND lease = $2 AND generation = $3
                   AND lease_until > clock_timestamp()",
                &[
                    &self.id,
                    &self.token,
                    &self.generation,
                    &target,
                    &error,
                    &delay,
                ],
            )
            .await?;

        if n == 0 {
            return Err(lost());
        }

        Ok(())
    }
}

pub async fn cancel(tx: &Transaction<'_>, project: Uuid, id: Uuid) -> Result<bool> {
    Ok(tx
        .execute(
            "UPDATE jobs
             SET state = 'cancelled', lease = NULL, lease_until = NULL, error_code = NULL
             WHERE project_id = $1 AND id = $2 AND state IN ('queued', 'running', 'retrying')",
            &[&project, &id],
        )
        .await?
        == 1)
}

pub async fn retry(
    tx: &Transaction<'_>,
    config: &WorkerConfig,
    project: Uuid,
    id: Uuid,
) -> Result<bool> {
    tx.query_one(
        "SELECT id FROM projects WHERE id = $1 FOR NO KEY UPDATE",
        &[&project],
    )
    .await?;

    let Some(row) = tx
        .query_opt(
            "SELECT bytes
             FROM jobs
             WHERE project_id = $1 AND id = $2 AND state IN ('failed', 'cancelled')
             FOR UPDATE",
            &[&project, &id],
        )
        .await?
    else {
        return Ok(false);
    };

    admit(tx, config, project, row.get(0)).await?;

    tx.execute(
        "UPDATE jobs
         SET state = 'queued', attempt = 0, progress = 0, error_code = NULL,
             available_at = clock_timestamp()
         WHERE id = $1",
        &[&id],
    )
    .await?;

    Ok(true)
}

#[derive(
    Copy, Clone, PartialEq, Eq, Debug, serde::Deserialize, serde::Serialize, schemars::JsonSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum JobState {
    Queued,
    Running,
    Retrying,
    Failed,
    Uncertain,
    Cancelled,
    Succeeded,
}

impl JobState {
    pub fn active(self) -> bool {
        matches!(self, Self::Queued | Self::Running | Self::Retrying)
    }
}

#[derive(Debug, serde::Deserialize, serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct JobSnapshot {
    id: Uuid,
    kind: String,
    pub state: JobState,
    pub revision: i64,
    attempt: i32,
    pub progress: i16,
    error: Option<String>,
    bytes: i64,
    updated_at: chrono::DateTime<chrono::Utc>,
    pub generation: i64,
    retry_at: Option<chrono::DateTime<chrono::Utc>>,
    pub history: Vec<JobAttempt>,
}

#[derive(Debug, serde::Deserialize, serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct JobAttempt {
    generation: i64,
    started_at: chrono::DateTime<chrono::Utc>,
    finished_at: Option<chrono::DateTime<chrono::Utc>>,
    outcome: Option<JobState>,
    pub error: Option<String>,
}

pub async fn snapshot(db: &impl GenericClient, project: Uuid, id: Uuid) -> Result<JobSnapshot> {
    Ok(db
        .query_opt(
            r#"
                SELECT jsonb_build_object(
                    'id', id,
                    'kind', kind,
                    'state', state,
                    'revision', revision,
                    'attempt', attempt,
                    'generation', generation,
                    'progress', progress,
                    'error', error_code,
                    'bytes', bytes,
                    'updatedAt', updated_at,
                    'retryAt', CASE WHEN state = 'retrying' THEN available_at END,
                    'history', (
                        SELECT coalesce(jsonb_agg(h ORDER BY h.generation DESC), '[]')
                        FROM (
                            SELECT generation, started_at AS "startedAt",
                                   finished_at AS "finishedAt", outcome, error_code AS error
                            FROM job_attempts
                            WHERE job_id = jobs.id
                            ORDER BY generation DESC
                            LIMIT 20
                        ) h
                    )
                )
                FROM jobs
                WHERE project_id = $1 AND id = $2
            "#,
            &[&project, &id],
        )
        .await?
        .ok_or_else(|| ApiError::new(404, "JOB_NOT_FOUND", "任务不存在"))?
        .try_get::<_, tokio_postgres::types::Json<JobSnapshot>>(0)?
        .0)
}
