use super::{App, Reply, content::require};
use crate::{access::Role, config::WorkerConfig, http::ApiError, identity::Session, jobs};
use axum::{
    Extension, Json, Router,
    extract::{Path, State},
    response::{
        IntoResponse, Sse,
        sse::{Event, KeepAlive},
    },
    routing::{get, post},
};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    convert::Infallible,
    sync::{Arc, Mutex},
    time::Duration,
};
use uuid::Uuid;

#[derive(Default)]
pub(super) struct Streams(Mutex<HashMap<Uuid, usize>>);

struct Permit(Arc<Streams>, Uuid);

impl Streams {
    fn acquire(self: &Arc<Self>, user: Uuid, cfg: &WorkerConfig) -> Result<Permit, ApiError> {
        let mut active = self.0.lock().unwrap();

        if active.values().sum::<usize>() >= cfg.max_streams
            || active.get(&user).copied().unwrap_or(0) >= cfg.max_streams_per_user
        {
            return Err(ApiError::new(429, "STREAM_LIMIT", "实时连接数已达上限").retry(5));
        }

        *active.entry(user).or_default() += 1;
        crate::metrics::STREAMS.inc();

        Ok(Permit(self.clone(), user))
    }
}

impl Drop for Permit {
    fn drop(&mut self) {
        crate::metrics::STREAMS.dec();
        let mut active = self.0.0.lock().unwrap();

        if let Some(n) = active.get_mut(&self.1) {
            *n -= 1;
            if *n == 0 {
                active.remove(&self.1);
            }
        }
    }
}

pub(super) fn routes() -> Router<App> {
    Router::new()
        .route("/control/projects/{id}/jobs", get(list))
        .route("/control/projects/{id}/jobs/{job}", get(detail))
        .route("/control/projects/{id}/jobs/{job}/events", get(events))
        .route("/control/projects/{id}/jobs/{job}/{action}", post(change))
}

async fn list(
    State(c): State<App>,
    Extension(session): Extension<Session>,
    Path(project): Path<Uuid>,
) -> Reply {
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    require(&tx, &session, project, Role::Viewer).await?;

    let items: Vec<Value> = tx
        .query(
            "SELECT jsonb_build_object(
                 'id', id,
                 'kind', kind,
                 'state', state,
                 'revision', revision,
                 'attempt', attempt,
                 'progress', progress,
                 'error', error_code,
                 'updatedAt', updated_at,
                 'bytes', bytes
             )
             FROM jobs
             WHERE project_id = $1
             ORDER BY created_at DESC, id
             LIMIT 100",
            &[&project],
        )
        .await?
        .iter()
        .map(|r| r.get(0))
        .collect();

    tx.commit().await?;

    Ok(Json(json!({"items": items})))
}

async fn read(c: &App, session: &Session, project: Uuid, id: Uuid) -> Result<Value, ApiError> {
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    require(&tx, session, project, Role::Viewer).await?;

    let data = jobs::snapshot(&*tx, project, id).await?;

    tx.commit().await?;

    Ok(data)
}

async fn detail(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path((project, id)): Path<(Uuid, Uuid)>,
) -> Reply {
    Ok(Json(read(&c, &s, project, id).await?))
}

async fn events(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path((project, id)): Path<(Uuid, Uuid)>,
) -> Result<impl IntoResponse, ApiError> {
    let permit = c.streams.acquire(s.identity_id, &c.config.worker)?;
    let first = read(&c, &s, project, id).await?;

    let stream = async_stream::stream! {
        let _permit = permit;
        let mut value = first;
        let mut revision = 0;
        let mut refresh = tokio::time::Instant::now();

        loop {
            let next = value["revision"].as_i64().unwrap_or_default();

            if next > revision {
                revision = next;
                yield Ok::<_, Infallible>(
                    Event::default()
                        .id(revision.to_string())
                        .data(value.to_string()),
                );
            }

            if !matches!(value["state"].as_str(), Some("queued" | "retrying" | "running")) {
                break
            }

            tokio::time::sleep(Duration::from_secs(1)).await;

            if refresh.elapsed() >= Duration::from_secs(30) {
                if c.refresh(&s).await.is_err() {
                    break
                }

                refresh = tokio::time::Instant::now();
            }

            let Ok(current) = read(&c, &s, project, id).await else {
                break
            };

            value = current;
        }
    };

    Ok((
        [("x-accel-buffering", "no")],
        Sse::new(stream).keep_alive(KeepAlive::default()),
    ))
}

async fn change(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path((project, id, action)): Path<(Uuid, Uuid, String)>,
) -> Reply {
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    let org = require(&tx, &s, project, Role::Maintainer).await?;

    tx.query_one(
        "SELECT id FROM projects WHERE id = $1 FOR NO KEY UPDATE",
        &[&project],
    )
    .await?;

    tx.query_opt(
        "SELECT m.id
         FROM mirror_files f
         JOIN mirrors m ON m.id = f.mirror_id AND m.generation = f.generation
         WHERE f.project_id = $1 AND f.job_id = $2 AND m.enabled
         FOR UPDATE OF m",
        &[&project, &id],
    )
    .await?
    .ok_or_else(|| ApiError::new(409, "JOB_MANAGED", "此任务由所属的发布计划或镜像管理"))?;

    let changed = match action.as_str() {
        "cancel" => jobs::cancel(&tx, project, id).await?,
        "retry" => jobs::retry(&tx, &c.config.worker, project, id).await?,
        _ => return Err(ApiError::invalid("action")),
    };

    if !changed {
        return Err(ApiError::new(
            409,
            "JOB_CHANGED",
            "任务状态已变化，请刷新后重试",
        ));
    }

    tx.execute(
        "INSERT INTO audit_events (actor_id, organization_id, action, target_id)
         VALUES ($1, $2, $3, $4)",
        &[&s.identity_id, &org, &format!("job.{action}"), &id],
    )
    .await?;

    let result = jobs::snapshot(&*tx, project, id).await?;

    tx.commit().await?;

    Ok(Json(result))
}
