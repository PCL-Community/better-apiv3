use super::{
    ApiError, AppState, DateTime, HeaderMap, Path, Project, Reply, State, Utc, Uuid, bounded_cache,
    invalid, iso, valid_slug,
};
use axum::{
    Json,
    extract::rejection::JsonRejection,
    http::{StatusCode, header},
    response::IntoResponse,
};
use chrono::TimeDelta;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use tokio_postgres::Row;

#[derive(Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
struct Service {
    slug: String,
    name: String,
    critical: bool,
    #[schemars(extend("enum" = ["operational", "unavailable", "degraded", "maintenance", "unknown"]))]
    status: String,
    reason: Option<String>,
    observed_at: Option<String>,
    valid_until: Option<String>,
}

fn aggregate(services: &[Service]) -> &'static str {
    for blocking in ["maintenance", "unavailable"] {
        if services.iter().any(|s| s.critical && s.status == blocking) {
            return blocking;
        }
    }

    if services
        .iter()
        .any(|s| !matches!(s.status.as_str(), "operational" | "unknown"))
    {
        return "degraded";
    }

    if services.is_empty() || services.iter().any(|s| s.status == "unknown") {
        return "unknown";
    }

    "operational"
}

fn reason<'a>(services: &'a [Service], status: &str, store_available: bool) -> Option<&'a str> {
    if services.is_empty() {
        return Some("no_services");
    }

    if !store_available && status == "unknown" {
        return Some("heartbeat_store_unavailable");
    }

    if !matches!(status, "unavailable" | "degraded") {
        return None;
    }

    let mut reports = services
        .iter()
        .filter(|s| s.reason.as_ref().is_some_and(|r| !r.is_empty()));

    reports
        .clone()
        .find(|s| s.critical && s.status == status)
        .or_else(|| {
            if status == "degraded" {
                reports.find(|s| s.status != "operational")
            } else {
                None
            }
        })
        .and_then(|s| s.reason.as_deref())
}

fn next_refresh(now: DateTime<Utc>) -> DateTime<Utc> {
    let seconds = (now.timestamp().div_euclid(10) + 2) * 10;
    DateTime::from_timestamp(seconds, 0).unwrap_or(now)
}

pub(super) async fn status(
    State(state): State<AppState>,
    Path((org, slug)): Path<(String, String)>,
) -> Reply {
    let db = state.db.get().await?;
    let project = Project::find(&db, &org, &slug).await?;
    let (cache, data) = health(&**db, project.id).await?;
    Ok(([(header::CACHE_CONTROL, cache)], Json(data)).into_response())
}

#[derive(Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Health {
    #[schemars(extend("enum" = ["operational", "unavailable", "degraded", "maintenance", "unknown"]))]
    status: &'static str,
    observed_at: Option<String>,
    valid_until: String,
    degraded_reason: Option<String>,
    services: Vec<Service>,
}

pub(crate) async fn health(
    db: &impl tokio_postgres::GenericClient,
    project: Uuid,
) -> Result<(String, Health), ApiError> {
    let statement = db
        .prepare(
            "SELECT s.*, max(c.last_used_at) AS last_report
             FROM lobby_services s
             LEFT JOIN lobby_credentials c ON c.service_id = s.id
             WHERE s.project_id = $1
             GROUP BY s.id
             ORDER BY s.created_at, s.id",
        )
        .await?;
    let rows = db.query(&statement, &[&project]).await?;
    let mut observations: HashMap<Uuid, Row> = HashMap::new();
    let mut available = true;

    if !rows.is_empty() {
        let ids = rows
            .iter()
            .map(|row| row.try_get::<_, Uuid>("id"))
            .collect::<Result<Vec<_>, _>>()?;

        match db
            .query(
                "SELECT * FROM lobby_observations WHERE service_id = ANY($1)",
                &[&ids],
            )
            .await
        {
            Ok(observed) => {
                for row in observed {
                    observations.insert(row.try_get("service_id")?, row);
                }
            }
            Err(error) => {
                eprintln!("Cannot read lobby observations: {error}");
                available = false;
            }
        }
    }

    let now = Utc::now();
    let mut latest = None;
    let mut refresh = next_refresh(now);
    let mut services = Vec::with_capacity(rows.len());

    for row in rows {
        let id: Uuid = row.try_get("id")?;
        let report = observations.get(&id);
        let observed: Option<DateTime<Utc>> = report
            .map(|r| r.try_get("observed_at"))
            .transpose()?
            .or(row.try_get("last_report")?);
        let seconds = row.try_get::<_, i32>("stale_after_seconds")?;
        let deadline = observed.map(|time| time + TimeDelta::seconds(seconds.into()));

        if let Some(valid) = deadline.filter(|end| *end > now) {
            refresh = refresh.min(valid);
        }

        latest = latest.max(observed);

        let (status, reason) = if row.try_get("maintenance")? {
            ("maintenance".to_owned(), None)
        } else if available && deadline.is_some_and(|end| end <= now) {
            (
                "unavailable".to_owned(),
                Some("heartbeat_timeout".to_owned()),
            )
        } else if let Some(report) = report {
            (report.try_get("status")?, report.try_get("reason")?)
        } else {
            ("unknown".to_owned(), None)
        };

        services.push(Service {
            slug: row.try_get("slug")?,
            name: row.try_get("name")?,
            critical: row.try_get("critical")?,
            status,
            reason,
            observed_at: observed.map(iso),
            valid_until: deadline.map(iso),
        });
    }

    let status = aggregate(&services);
    let cache = if available {
        bounded_cache(refresh, 15)
    } else {
        "no-store".to_owned()
    };

    Ok((
        cache,
        Health {
            status,
            observed_at: latest.map(iso),
            valid_until: iso(refresh),
            degraded_reason: reason(&services, status, available).map(str::to_owned),
            services,
        },
    ))
}

#[derive(Deserialize)]
pub(super) struct Heartbeat {
    status: String,
    reason: Option<String>,
}

fn bearer_digest(headers: &HeaderMap) -> Result<Vec<u8>, ApiError> {
    let mut parts = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .split_ascii_whitespace();

    if let (Some(scheme), Some(value), None) = (parts.next(), parts.next(), parts.next())
        && scheme.eq_ignore_ascii_case("bearer")
    {
        return Ok(Sha256::digest(value.as_bytes()).to_vec());
    }

    Err(ApiError::new(401, "UNAUTHENTICATED", "缺少有效的服务凭证"))
}

fn unauthorized() -> ApiError {
    ApiError::new(401, "CREDENTIAL_INVALID", "服务凭证无效或已过期")
}

pub(super) async fn heartbeat(
    State(state): State<AppState>,
    Path((org, project, service)): Path<(String, String, String)>,
    headers: HeaderMap,
    body: Result<Json<Heartbeat>, JsonRejection>,
) -> Reply {
    let Json(body) = body.map_err(|err| {
        if err.status() == StatusCode::PAYLOAD_TOO_LARGE {
            ApiError::new(413, "PAYLOAD_TOO_LARGE", "心跳请求体不能超过 8 KiB")
        } else {
            invalid()
        }
    })?;
    let reason = body.reason.as_deref().map(str::trim);

    if !valid_slug(&service)
        || !matches!(
            body.status.as_str(),
            "operational" | "degraded" | "unavailable"
        )
        || reason.is_some_and(|s| s.encode_utf16().count() > 200 || s.contains('\0'))
    {
        return Err(invalid());
    }

    let mut db = state.db.get().await?;
    let project = Project::find(&db, &org, &project).await?;

    let service = db
        .query_opt(
            "SELECT id FROM lobby_services WHERE project_id = $1 AND slug = $2",
            &[&project.id, &service],
        )
        .await?
        .ok_or_else(|| ApiError::new(404, "SERVICE_NOT_FOUND", "大厅服务不存在"))?;
    let id: Uuid = service.try_get("id")?;
    let digest = bearer_digest(&headers)?;

    let tx = db.transaction().await?;

    let credential = tx
        .query_opt(
            "SELECT c.id, c.last_used_at, c.expires_at, s.stale_after_seconds
             FROM lobby_credentials c
             JOIN lobby_services s ON c.service_id = s.id
             WHERE c.service_id = $1 AND c.token_digest = $2 AND c.revoked_at IS NULL
             FOR UPDATE OF s, c",
            &[&id, &digest],
        )
        .await?
        .ok_or_else(unauthorized)?;

    let observed: DateTime<Utc> = tx
        .query_one("SELECT clock_timestamp()::timestamptz(3)", &[])
        .await?
        .try_get(0)?;
    let expires: Option<DateTime<Utc>> = credential.try_get("expires_at")?;

    if expires.is_some_and(|at| at <= observed) {
        return Err(unauthorized());
    }

    let last: Option<DateTime<Utc>> = credential.try_get("last_used_at")?;

    if last.is_some_and(|at| observed - at < TimeDelta::seconds(5)) {
        return Err(ApiError::new(429, "RATE_LIMITED", "心跳过于频繁").retry(5));
    }

    let credential_id: Uuid = credential.try_get("id")?;
    let valid =
        observed + TimeDelta::seconds(credential.try_get::<_, i32>("stale_after_seconds")?.into());

    tx.execute(
        "INSERT INTO lobby_observations (service_id, observed_at, status, reason)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (service_id) DO UPDATE
         SET observed_at = EXCLUDED.observed_at,
             status = EXCLUDED.status,
             reason = EXCLUDED.reason",
        &[&id, &observed, &body.status, &reason],
    )
    .await
    .map_err(|_| ApiError::new(503, "HEARTBEAT_STORE_UNAVAILABLE", "心跳存储暂不可用"))?;

    tx.execute(
        "UPDATE lobby_credentials SET last_used_at = $1 WHERE id = $2",
        &[&observed, &credential_id],
    )
    .await?;

    tx.commit().await?;

    Ok((
        [(header::CACHE_CONTROL, "no-store")],
        Json(json!({"observedAt": iso(observed), "validUntil": iso(valid)})),
    )
        .into_response())
}
