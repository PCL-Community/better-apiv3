mod announcements;
pub mod editor;
pub(crate) mod lobby;
mod locale;

use crate::{AppState, http::ApiError};
use announcements::{Filters, Page};
use axum::{
    Router,
    body::{Body, Bytes},
    extract::{Path, Query, State, rejection::QueryRejection},
    http::{HeaderMap, header},
    response::Response,
    routing::{get, post},
};
use chrono::{DateTime, SecondsFormat, Utc};
use deadpool_postgres::Client;
use locale::Languages;
pub(crate) use locale::normalize_locale;
use moka::future::Cache;
use serde::{Deserialize, Serialize};
use std::time::Duration;
use uuid::Uuid;

type Reply = Result<Response, ApiError>;

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/v3/{org}/{project}/announcements",
            get(announcements::list),
        )
        .route(
            "/v3/{org}/{project}/announcements/{id}",
            get(announcements::detail),
        )
        .route("/v3/{org}/{project}/releases/{id}/notes", get(notes))
        .route("/v3/{org}/{project}/lobby/status", get(lobby::status))
        .route(
            "/v3/{org}/{project}/lobby/services/{service}/heartbeat",
            post(lobby::heartbeat).layer(axum::extract::DefaultBodyLimit::max(8192)),
        )
}

fn invalid() -> ApiError {
    ApiError::new(400, "VALIDATION_ERROR", "请求参数不合法")
}

fn bad_response() -> ApiError {
    ApiError::new(500, "INTERNAL_ERROR", "生成响应失败")
}

fn parse_id(value: &str) -> Result<Uuid, ApiError> {
    let id = Uuid::try_parse(value).map_err(|_| invalid())?;

    if id.hyphenated().to_string().eq_ignore_ascii_case(value) {
        Ok(id)
    } else {
        Err(invalid())
    }
}

fn iso(time: DateTime<Utc>) -> String {
    time.to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn bounded_cache(deadline: DateTime<Utc>, maximum: i64) -> String {
    let age = (deadline - Utc::now()).num_seconds().clamp(0, maximum);
    format!("public, max-age={age}, must-revalidate")
}

fn valid_package(value: &str) -> bool {
    (1..=32).contains(&value.len())
        && !value.starts_with('-')
        && value
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
}

fn valid_slug(value: &str) -> bool {
    (1..=63).contains(&value.len())
        && !value.starts_with('-')
        && !value.ends_with('-')
        && value
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
}

#[derive(Clone, Hash, Eq, PartialEq)]
struct Project {
    id: Uuid,
    revision: i64,
    locales: Vec<String>,
    default: String,
}

impl Project {
    async fn find(db: &Client, org: &str, slug: &str) -> Result<Self, ApiError> {
        if org.encode_utf16().count() > 63 || slug.encode_utf16().count() > 63 {
            return Err(invalid());
        }

        let query = db
            .prepare_cached(
                "SELECT p.id, p.content_revision, p.locales, p.default_locale
                 FROM projects p
                 JOIN organizations o ON o.id = p.organization_id
                 WHERE o.slug = $1 AND p.slug = $2 AND p.visibility = 'public'",
            )
            .await?;

        let row = db
            .query_opt(&query, &[&org, &slug])
            .await?
            .ok_or_else(|| ApiError::new(404, "PROJECT_NOT_FOUND", "项目不存在"))?;

        Ok(Self {
            id: row.try_get("id")?,
            revision: row.try_get("content_revision")?,
            locales: row.try_get("locales")?,
            default: row.try_get("default_locale")?,
        })
    }
}

#[derive(Clone, Hash, Eq, PartialEq)]
enum Resource {
    Announcements(Filters),
    Notes(Uuid),
}

#[derive(Clone, Hash, Eq, PartialEq)]
struct ContentKey {
    project: Project,
    requested: String,
    resource: Resource,
}

#[derive(Clone)]
struct Representation {
    json: Bytes,
    language: Option<String>,
    boundary: Option<DateTime<Utc>>,
}

impl Representation {
    fn new<T: Serialize>(
        body: &T,
        language: Option<String>,
        boundary: Option<DateTime<Utc>>,
    ) -> Result<Self, ApiError> {
        Ok(Self {
            json: Bytes::from(serde_json::to_vec(body).map_err(|_| bad_response())?),
            language,
            boundary,
        })
    }

    fn response(self) -> Reply {
        let mut builder = Response::builder()
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::VARY, "Accept-Language")
            .header(
                header::CACHE_CONTROL,
                match self.boundary {
                    Some(end) => bounded_cache(end, 60),
                    None => "public, max-age=60, stale-while-revalidate=30".to_owned(),
                },
            );

        if let Some(language) = self.language {
            builder = builder.header(header::CONTENT_LANGUAGE, language);
        }

        builder
            .body(Body::from(self.json))
            .map_err(|_| bad_response())
    }
}

#[derive(Clone)]
pub(crate) struct ContentCache(Cache<ContentKey, Representation>);

impl Default for ContentCache {
    fn default() -> Self {
        Self(
            Cache::builder()
                .max_capacity(32 * 1024 * 1024)
                .weigher(|_: &ContentKey, value: &Representation| {
                    (value.json.len() + 8192).max(65536) as u32
                })
                .time_to_live(Duration::from_secs(60))
                .build(),
        )
    }
}

async fn render(
    state: AppState,
    org: String,
    slug: String,
    query: Option<&str>,
    headers: HeaderMap,
    resource: Resource,
) -> Reply {
    let timer = crate::metrics::WAIT
        .with_label_values(&["content_pool"])
        .start_timer();
    let db = state.db.get().await?;
    timer.observe_duration();
    let project = Project::find(&db, &org, &slug).await?;
    let accept = headers
        .get(header::ACCEPT_LANGUAGE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default();
    let languages = Languages::negotiate(query, accept, &project.locales, &project.default);
    let key = ContentKey {
        project,
        requested: languages.requested.clone(),
        resource,
    };

    let cache = &state.content.0;

    for _ in 0..2 {
        let mut miss = false;

        let representation = cache
            .try_get_with_by_ref(&key, async {
                miss = true;

                match &key.resource {
                    Resource::Announcements(filters) => {
                        Page::load(&db, &key.project, &languages, filters).await
                    }
                    Resource::Notes(id) => load_notes(&db, &key.project, &languages, *id).await,
                }
            })
            .await
            .map_err(|error| (*error).clone())?;

        let kind = match key.resource {
            Resource::Announcements(_) => "announcements",
            Resource::Notes(_) => "notes",
        };

        crate::metrics::CACHE
            .with_label_values(&[kind, if miss { "miss" } else { "reused" }])
            .inc();

        if representation
            .boundary
            .is_none_or(|deadline| deadline > Utc::now())
        {
            return representation.response();
        }

        cache.invalidate(&key).await;
    }

    Err(ApiError::new(
        503,
        "CACHE_VALUE_EXPIRED",
        "内容已过期，请稍后重试",
    ))
}

#[derive(Deserialize)]
struct LocaleQuery {
    locale: Option<String>,
}

async fn notes(
    State(state): State<AppState>,
    Path((org, project, id)): Path<(String, String, String)>,
    query: Result<Query<LocaleQuery>, QueryRejection>,
    headers: HeaderMap,
) -> Reply {
    let Query(query) = query.map_err(|_| invalid())?;

    if query
        .locale
        .as_ref()
        .is_some_and(|value| !(2..=35).contains(&value.encode_utf16().count()))
    {
        return Err(invalid());
    }

    render(
        state,
        org,
        project,
        query.locale.as_deref(),
        headers,
        Resource::Notes(parse_id(&id)?),
    )
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Notes<'a> {
    release_id: Uuid,
    version: String,
    version_code: i32,
    requested_locale: &'a str,
    locale: String,
    fallback_used: bool,
    available_locales: Vec<String>,
    notes_markdown: String,
    github_published: bool,
}

async fn load_notes(
    db: &Client,
    project: &Project,
    languages: &Languages,
    id: Uuid,
) -> Result<Representation, ApiError> {
    let query = db
        .prepare_cached(
            "SELECT r.version, r.version_code,
                    r.published_at <= statement_timestamp() AS public,
                    r.github_published_at IS NOT NULL AS github_published,
                    n.locale, n.markdown, choices.available
             FROM release_descriptions r
             CROSS JOIN LATERAL (
                 SELECT array_agg(locale ORDER BY array_position($3::text[], locale)) AS available,
                        (array_agg(locale ORDER BY array_position($4::text[], locale)))[1]
                            AS preferred
                 FROM release_notes
                 WHERE release_id = r.id AND locale = ANY($3) AND markdown ~ '[^[:space:]]'
             ) choices
             LEFT JOIN release_notes n ON n.release_id = r.id AND n.locale = choices.preferred
             WHERE r.project_id = $1 AND r.id = $2",
        )
        .await?;

    let row = db
        .query_opt(
            &query,
            &[&project.id, &id, &project.locales, &languages.preference],
        )
        .await?
        .ok_or_else(|| ApiError::new(404, "RELEASE_NOT_FOUND", "版本不存在"))?;

    if row.try_get::<_, Option<bool>>("public")? != Some(true) {
        return Err(ApiError::new(
            404,
            "RELEASE_NOT_PUBLIC",
            "版本还没有公开部署",
        ));
    }

    let selected: Option<String> = row.try_get("locale")?;
    let fallback_used = selected
        .as_ref()
        .is_some_and(|tag| tag != &languages.requested);
    let locale = selected
        .or_else(|| languages.preference.first().cloned())
        .unwrap_or_else(|| project.default.clone());

    let body = Notes {
        release_id: id,
        version: row.try_get("version")?,
        version_code: row.try_get("version_code")?,
        requested_locale: &languages.requested,
        locale: locale.clone(),
        fallback_used,
        available_locales: row
            .try_get::<_, Option<Vec<String>>>("available")?
            .unwrap_or_default(),
        notes_markdown: row
            .try_get::<_, Option<String>>("markdown")?
            .unwrap_or_default(),
        github_published: row.try_get("github_published")?,
    };

    Representation::new(&body, Some(locale), None)
}
