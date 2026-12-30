pub mod access;
pub mod config;
pub mod console;
pub mod content;
pub mod db;
mod distribution;
pub mod dsse;
pub mod github;
pub mod heartbeat;
pub mod http;
pub mod identity;
pub mod jobs;
mod limits;
pub mod metrics;
pub mod mirrors;
pub mod openapi;
pub mod passkeys;
pub mod publication;
pub mod recovery;
pub mod release;
pub mod retention;
pub mod service;
pub mod signer;
pub mod storage;
mod updates;
pub mod worker;

use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode, header},
    middleware,
    response::IntoResponse,
    routing::get,
};
use config::Config;
use deadpool_postgres::Pool;
use http::ApiError;
use serde_json::json;
use std::{collections::HashMap, sync::Arc, time::Duration};
use tokio::{
    sync::Mutex,
    time::{Instant, timeout},
};
use tower_http::compression::CompressionLayer;

#[derive(Clone)]
pub struct AppState {
    pub db: Pool,
    pub(crate) content: content::ContentCache,
    pub store: Option<storage::Store>,
    pub config: Arc<Config>,
    limits: Arc<limits::Limits>,
    reads: Arc<updates::Reads>,
    readiness: Arc<Mutex<Option<(Instant, Checks)>>>,
}

impl AppState {
    pub fn new(db: Pool, config: Config, redis: Option<redis::Client>) -> anyhow::Result<Self> {
        config.validate()?;

        Ok(Self {
            content: Default::default(),
            db,
            store: storage::Store::new(&config)?,
            limits: Arc::new(limits::Limits::new(&config, redis)),
            reads: Arc::new(updates::Reads::new(config.simultaneous_reads)),
            config: Arc::new(config),
            readiness: Arc::default(),
        })
    }
}

pub fn router(state: AppState) -> Router {
    Router::new()
        .route("/v3/openapi.json", get(openapi::public))
        .route("/v3/health", get(health))
        .route("/v3/ready", get(ready))
        .route("/v3/{org}/{project}", get(metadata))
        .route("/v3/{org}/{project}/", get(metadata))
        .merge(updates::router())
        .merge(content::router())
        .merge(distribution::router())
        .merge(publication::broker::router())
        .fallback(|| async { ApiError::new(404, "ROUTE_NOT_FOUND", "接口不存在") })
        .layer(middleware::from_fn_with_state(state.clone(), http::handle))
        .layer(CompressionLayer::new().compress_when(
            |status: StatusCode, _, headers: &HeaderMap, _: &axum::http::Extensions| {
                status == StatusCode::OK
                    && !headers.contains_key("content-digest")
                    && headers
                        .get(header::CONTENT_TYPE)
                        .is_some_and(|v| v.as_bytes().starts_with(b"application/json"))
                    && !headers
                        .get(header::CACHE_CONTROL)
                        .is_some_and(|v| v == "no-store")
            },
        ))
        .layer(middleware::from_fn(http::finish))
        .with_state(state)
}

async fn metadata(
    State(state): State<AppState>,
    Path((org, project)): Path<(String, String)>,
) -> Result<impl IntoResponse, ApiError> {
    for (name, value) in [("org", &org), ("project", &project)] {
        if value.encode_utf16().count() > 63 {
            return Err(ApiError::invalid(name));
        }
    }

    let db = state.db.get().await?;

    let stmt = db
        .prepare_cached(
            "SELECT jsonb_build_object(
                 'organization', jsonb_build_object('slug', o.slug, 'name', o.name),
                 'project', jsonb_build_object(
                     'slug', p.slug,
                     'name', p.name,
                     'defaultLocale', p.default_locale,
                     'supportedLocales', p.locales
                 ),
                 'channels', coalesce((
                     SELECT jsonb_agg(
                         jsonb_build_object('slug', slug, 'name', name)
                         ORDER BY created_at, id
                     )
                     FROM channels
                     WHERE project_id = p.id
                 ), '[]'::jsonb),
                 'targets', coalesce((
                     SELECT jsonb_agg(
                         jsonb_build_object(
                             'platform', platform,
                             'arch', arch,
                             'packageFormat', package_format,
                             'delivery', delivery,
                             'label', label
                         )
                         ORDER BY platform, arch, package_format
                     )
                     FROM project_targets
                     WHERE project_id = p.id
                 ), '[]'::jsonb)
             )
             FROM projects p
             JOIN organizations o ON o.id = p.organization_id
             WHERE o.slug = $1 AND p.slug = $2 AND p.visibility = 'public'",
        )
        .await?;

    let row = db
        .query_opt(&stmt, &[&org, &project])
        .await?
        .ok_or_else(|| ApiError::new(404, "PROJECT_NOT_FOUND", "项目不存在"))?;

    Ok((
        [(header::CACHE_CONTROL, "public, max-age=300")],
        Json(row.try_get::<_, serde_json::Value>(0)?),
    ))
}

fn now() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

async fn health() -> impl IntoResponse {
    (
        [(header::CACHE_CONTROL, "no-store")],
        Json(json!({"status": "ok", "time": now()})),
    )
}

#[derive(Clone, Copy, serde::Serialize)]
struct Checks {
    postgres: &'static str,
    redis: &'static str,
    storage: &'static str,
}

async fn probe(f: impl Future<Output = bool>) -> &'static str {
    if timeout(Duration::from_millis(1500), f)
        .await
        .unwrap_or(false)
    {
        "ok"
    } else {
        "error"
    }
}

async fn dependencies(state: &AppState) -> Checks {
    let mut cache = state.readiness.lock().await;

    if let Some((time, checks)) = *cache
        && time.elapsed() < Duration::from_millis(250)
    {
        return checks;
    }

    let (postgres, redis, storage) = tokio::join!(
        probe(async {
            match state.db.get().await {
                Ok(c) => c.simple_query("SELECT 1").await.is_ok(),
                Err(_) => false,
            }
        }),
        state.limits.probe(),
        async {
            match &state.store {
                Some(store) => probe(async { store.probe().await.is_ok() }).await,
                None => "skipped",
            }
        },
    );

    let checks = Checks {
        postgres,
        redis,
        storage,
    };

    *cache = Some((Instant::now(), checks));

    checks
}

async fn ready(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> Result<impl IntoResponse, ApiError> {
    let deployment = match params.get("scope").map(String::as_str) {
        Some("deployment") => true,
        Some("read") | None => false,
        _ => return Err(ApiError::invalid("scope")),
    };

    let checks = dependencies(&state).await;
    let ok = checks.postgres == "ok"
        && if deployment {
            checks.redis == "ok" && checks.storage == "ok"
        } else {
            checks.storage != "error"
        };

    Ok((
        if ok {
            StatusCode::OK
        } else {
            StatusCode::SERVICE_UNAVAILABLE
        },
        [(header::CACHE_CONTROL, "no-store")],
        Json(json!({
            "status": if ok { "ready" } else { "degraded" },
            "checks": checks,
            "time": now(),
        })),
    ))
}
