use super::{
    ApiError, AppState, Client, DateTime, HeaderMap, Languages, LocaleQuery, Path, Project, Query,
    QueryRejection, Reply, Representation, Resource, State, Utc, Uuid, invalid, iso, parse_id,
    render, valid_slug,
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Deserialize)]
pub(super) struct ListQuery {
    locale: Option<String>,
    channel: Option<String>,
    platform: Option<String>,
    package: Option<String>,
    cursor: Option<String>,
    limit: Option<u8>,
}

#[derive(Deserialize, Serialize, Clone, Hash, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct Cursor {
    pinned: bool,
    published_at: String,
    id: Uuid,
}

impl Cursor {
    fn decode(raw: &str) -> Result<Self, ApiError> {
        let invalid = || ApiError::new(400, "INVALID_CURSOR", "游标无效");
        let data = URL_SAFE_NO_PAD.decode(raw).map_err(|_| invalid())?;
        let cursor: Self = serde_json::from_slice(&data).map_err(|_| invalid())?;

        if !cursor.published_at.ends_with('Z')
            || cursor.published_at.parse::<DateTime<Utc>>().is_err()
        {
            return Err(invalid());
        }

        Ok(cursor)
    }

    fn encode(&self) -> Result<String, ApiError> {
        serde_json::to_vec(self)
            .map(|bytes| URL_SAFE_NO_PAD.encode(bytes))
            .map_err(|_| super::bad_response())
    }
}

#[derive(Clone, Hash, PartialEq, Eq)]
pub(super) struct Filters {
    id: Option<Uuid>,
    channel: Option<String>,
    platform: Option<String>,
    package: Option<String>,
    cursor: Option<Cursor>,
    limit: u8,
}

fn clean_locale(locale: Option<&str>) -> Result<Option<&str>, ApiError> {
    let locale = locale.map(str::trim);
    if locale.is_some_and(|s| s.encode_utf16().count() > 35) {
        return Err(invalid());
    }
    Ok(locale)
}

pub(super) async fn list(
    State(state): State<AppState>,
    Path((org, slug)): Path<(String, String)>,
    query: Result<Query<ListQuery>, QueryRejection>,
    headers: HeaderMap,
) -> Reply {
    let Query(query) = query.map_err(|_| invalid())?;
    let channel = query.channel.as_deref().map(str::trim);
    let package = query.package.as_deref().map(str::trim);
    let limit = query.limit.unwrap_or(20);

    if !(1..=50).contains(&limit)
        || channel.is_some_and(|s| !valid_slug(s))
        || package.is_some_and(|s| !super::valid_package(s))
        || query
            .platform
            .as_deref()
            .is_some_and(|p| !matches!(p, "linux" | "macos" | "windows"))
        || query.cursor.as_ref().is_some_and(|s| s.len() > 512)
    {
        return Err(invalid());
    }

    let cursor = query
        .cursor
        .as_deref()
        .filter(|value| !value.is_empty())
        .map(Cursor::decode)
        .transpose()?;

    let filters = Filters {
        id: None,
        channel: channel.map(String::from),
        platform: query.platform,
        package: package.map(String::from),
        cursor,
        limit,
    };

    render(
        state,
        org,
        slug,
        clean_locale(query.locale.as_deref())?,
        headers,
        Resource::Announcements(filters),
    )
    .await
}

pub(super) async fn detail(
    State(state): State<AppState>,
    Path((org, slug, id)): Path<(String, String, String)>,
    query: Result<Query<LocaleQuery>, QueryRejection>,
    headers: HeaderMap,
) -> Reply {
    let Query(query) = query.map_err(|_| invalid())?;

    let filters = Filters {
        id: Some(parse_id(&id)?),
        channel: None,
        platform: None,
        package: None,
        cursor: None,
        limit: 1,
    };

    render(
        state,
        org,
        slug,
        clean_locale(query.locale.as_deref())?,
        headers,
        Resource::Announcements(filters),
    )
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Announcement {
    id: Uuid,
    title: String,
    body_markdown: String,
    actions: Value,
    locale: String,
    fallback_used: bool,
    available_locales: Vec<String>,
    published_at: String,
    pinned: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    requested_locale: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Page {
    items: Vec<Announcement>,
    next_cursor: Option<String>,
    requested_locale: String,
}

impl Page {
    pub(super) async fn load(
        db: &Client,
        project: &Project,
        languages: &Languages,
        filters: &Filters,
    ) -> Result<Representation, ApiError> {
        let query = db.prepare_cached(include_str!("announcements.sql")).await?;
        let cursor = filters.cursor.as_ref();
        let date = cursor
            .map(|c| c.published_at.parse::<DateTime<Utc>>())
            .transpose()
            .map_err(|_| invalid())?;
        let limit = filters.limit as usize;

        let rows = db
            .query(
                &query,
                &[
                    &project.id,
                    &project.locales,
                    &languages.preference,
                    &filters.id,
                    &filters.channel,
                    &filters.platform,
                    &filters.package,
                    &cursor.map(|c| c.pinned),
                    &date,
                    &cursor.map(|c| c.id),
                    &(limit as i64 + 1),
                ],
            )
            .await?;
        let boundary = rows[0].try_get("boundary")?;
        let mut items = Vec::with_capacity(rows.len().min(limit));

        for row in rows.iter().take(limit) {
            let Some(id) = row.try_get("id")? else {
                continue;
            };

            let locale: String = row.try_get("locale")?;

            items.push(Announcement {
                id,
                title: row.try_get("title")?,
                body_markdown: row.try_get("body_markdown")?,
                actions: row.try_get("actions")?,
                fallback_used: locale != languages.requested,
                locale,
                available_locales: row.try_get("available")?,
                published_at: iso(row.try_get("published_at")?),
                pinned: row.try_get("pinned")?,
                requested_locale: filters.id.map(|_| languages.requested.clone()),
            });
        }

        if filters.id.is_some() {
            let item = items
                .pop()
                .ok_or_else(|| ApiError::new(404, "ANNOUNCEMENT_NOT_FOUND", "公告不存在"))?;
            return Representation::new(&item, Some(item.locale.clone()), boundary);
        }

        let next_cursor = if rows.len() > limit {
            items
                .last()
                .map(|item| {
                    Cursor {
                        pinned: item.pinned,
                        published_at: item.published_at.clone(),
                        id: item.id,
                    }
                    .encode()
                })
                .transpose()?
        } else {
            None
        };

        let page = Page {
            items,
            next_cursor,
            requested_locale: languages.requested.clone(),
        };

        Representation::new(&page, None, boundary)
    }
}
