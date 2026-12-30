use super::{
    BINARY, IMMUTABLE, Reply, XML, hex_digest, invalid, project_missing, representation, respond,
    valid_component,
};
use crate::{AppState, http::ApiError};
use axum::extract::{Path, Query, State, rejection::QueryRejection};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use uuid::Uuid;

#[derive(Deserialize)]
pub(super) struct FeedQuery {
    release_id: Option<Uuid>,
    arch: Option<String>,
    package_format: Option<String>,
}

pub(super) fn require_feed(enabled: Option<bool>) -> Result<(), ApiError> {
    if enabled != Some(true) {
        return Err(ApiError::new(
            404,
            "SPARKLE_NOT_ENABLED",
            "该项目未启用 Sparkle Appcast",
        ));
    }

    Ok(())
}

pub(super) async fn feed(
    State(state): State<AppState>,
    Path((org, project, channel)): Path<(String, String, String)>,
    query: Result<Query<FeedQuery>, QueryRejection>,
) -> Reply {
    let Query(q) = query.map_err(|_| invalid())?;
    let package = q.package_format.as_deref().map(str::trim);

    if q.arch
        .as_deref()
        .is_some_and(|a| !matches!(a, "x64" | "arm64" | "universal"))
        || package.is_some_and(|p| !valid_component(p))
    {
        return Err(invalid());
    }

    let row = state
        .db
        .get()
        .await?
        .query_opt(
            "SELECT f.enabled, c.id IS NOT NULL AS has_channel, item.arch, item.matches,
                    item.digest, item.xml, item.expires_at > now() AS valid,
                    coalesce(h.action = 'pause', false) AND item.kind <> 'pause' AS blocked
             FROM projects p
             JOIN organizations o ON o.id = p.organization_id
             LEFT JOIN sparkle_feeds f ON f.project_id = p.id
             LEFT JOIN channels c ON c.project_id = p.id AND c.slug = $3
             LEFT JOIN channel_heads h ON h.channel_id = c.id
             LEFT JOIN LATERAL (
                 SELECT matched.*, count(*) OVER () AS matches
                 FROM (
                     SELECT DISTINCT ON (s.arch, s.package_format)
                            s.arch, s.digest, s.xml, s.expires_at, s.kind
                     FROM sparkle_publications s
                     WHERE s.channel_id = c.id AND s.published_at <= now()
                       AND ($4::text IS NULL OR s.arch = $4)
                       AND ($5::text IS NULL OR s.package_format = $5)
                       AND (
                           ($6::uuid IS NULL AND s.is_current)
                           OR (s.release_id = $6 AND EXISTS (
                               SELECT 1 FROM sparkle_publications active
                               WHERE active.channel_id = c.id AND active.is_current
                                 AND active.published_at <= now()
                                 AND active.arch = s.arch
                                 AND active.package_format = s.package_format
                           ))
                       )
                     ORDER BY s.arch, s.package_format, s.revision DESC
                 ) matched
                 ORDER BY (arch = 'universal') DESC
                 LIMIT 1
             ) item ON true
             WHERE o.slug = $1 AND p.slug = $2 AND p.visibility = 'public'",
            &[&org, &project, &channel, &q.arch, &package, &q.release_id],
        )
        .await?
        .ok_or_else(project_missing)?;

    require_feed(row.get("enabled"))?;

    if !row.get::<_, bool>("has_channel") {
        return Err(ApiError::new(404, "CHANNEL_NOT_FOUND", "频道不存在"));
    }

    if row.get::<_, Option<i64>>("matches").is_some_and(|n| n > 1)
        && row.get::<_, &str>("arch") != "universal"
    {
        return Err(ApiError::new(
            400,
            "VALIDATION_ERROR",
            "存在多个 macOS 架构目标，请指定 arch 或 package_format 查询参数",
        ));
    }

    if row.get::<_, Option<bool>>("valid") != Some(true) || row.get::<_, bool>("blocked") {
        return Err(ApiError::new(
            404,
            "NO_DEPLOYMENT",
            "当前频道没有可用的 Sparkle Appcast",
        ));
    }

    let sha: &str = row.get("digest");
    let path = format!("/v3/{org}/{project}/sparkle/publications/{sha}.xml");
    let links = ["mldsa", "rsa"].map(|suffix| {
        format!("<{path}.{suffix}>; rel=\"signature\"; type=\"application/octet-stream\"")
    });
    let bytes: Vec<u8> = row.get("xml");

    respond(
        representation(
            XML,
            &Sha256::digest(&bytes),
            sha,
            "public, no-cache, must-revalidate",
        )
        .header("link", links.join(", ")),
        bytes,
    )
}

pub(super) async fn object(
    State(state): State<AppState>,
    Path((org, project, file)): Path<(String, String, String)>,
) -> Reply {
    let (sha, suffix) = file.split_once(".xml").ok_or_else(invalid)?;

    if !hex_digest(sha, 64) || !matches!(suffix, "" | ".mldsa" | ".rsa") {
        return Err(invalid());
    }

    let row = state
        .db
        .get()
        .await?
        .query_opt(
            "SELECT CASE $4::text
                        WHEN '.mldsa' THEN s.mldsa
                        WHEN '.rsa' THEN s.rsa
                        ELSE s.xml
                    END
             FROM projects p
             JOIN organizations o ON o.id = p.organization_id
             LEFT JOIN sparkle_publications s ON s.project_id = p.id
                 AND s.digest = $3 AND s.published_at <= now()
             WHERE o.slug = $1 AND p.slug = $2 AND p.visibility = 'public'",
            &[&org, &project, &sha, &suffix],
        )
        .await?
        .ok_or_else(project_missing)?;

    let bytes = row
        .get::<_, Option<Vec<u8>>>(0)
        .ok_or_else(|| ApiError::new(404, "MANIFEST_NOT_FOUND", "Sparkle Appcast 不存在"))?;

    let (content_type, tag) = if suffix.is_empty() {
        (XML, ".xml")
    } else {
        (BINARY, suffix)
    };

    respond(
        representation(
            content_type,
            &Sha256::digest(&bytes),
            &format!("{sha}{tag}"),
            IMMUTABLE,
        ),
        bytes,
    )
}
