use super::{App, Reply};
use crate::{
    access::{self, Role},
    content::normalize_locale,
    http::ApiError,
    identity::Session,
};
use axum::{
    Extension, Json, Router,
    extract::{Path, State},
    routing::{get, post},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashSet;
use tokio_postgres::{Transaction, error::SqlState};
use uuid::Uuid;

type Result<T> = std::result::Result<T, ApiError>;

pub(super) fn routes() -> Router<App> {
    Router::new()
        .route("/control/organizations/{id}/projects", post(create))
        .route(
            "/control/projects/{id}/settings",
            get(settings).post(change),
        )
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "CreateChannel")]
struct Channel {
    name: String,
    slug: String,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "CreateProject")]
pub(super) struct Project {
    name: String,
    slug: String,
    default_locale: Option<String>,
    locales: Option<Vec<String>>,
    channels: Option<Vec<Channel>>,
    features: Option<Value>,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "ChangeProject")]
pub(super) struct Change {
    revision: i64,
    edit: Edit,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
#[schemars(rename = "ProjectEdit")]
enum Edit {
    General {
        name: String,
        features: Option<Value>,
    },
    Locales {
        default_locale: String,
        locales: Vec<String>,
    },
    AddChannel(Channel),
    RenameChannel {
        id: Uuid,
        name: String,
    },
    DeleteChannel {
        id: Uuid,
    },
    AddTarget {
        platform: String,
        arch: String,
        package_format: String,
        delivery: String,
        label: Option<String>,
    },
    RenameTarget {
        id: Uuid,
        label: Option<String>,
    },
    DeleteTarget {
        id: Uuid,
    },
}

fn conflict(code: &'static str, message: &'static str) -> ApiError {
    ApiError::new(409, code, message)
}

fn project_missing() -> ApiError {
    ApiError::new(404, "PROJECT_NOT_FOUND", "项目不存在")
}

fn channel_missing() -> ApiError {
    ApiError::new(404, "CHANNEL_NOT_FOUND", "频道不存在")
}

fn target_missing() -> ApiError {
    ApiError::new(404, "TARGET_NOT_FOUND", "构建目标不存在")
}

fn text<'a>(value: &'a str, field: &'static str, max: usize) -> Result<&'a str> {
    let value = value.trim();
    if value.is_empty() || value.encode_utf16().count() > max || value.contains('\0') {
        return Err(ApiError::invalid(field));
    }
    Ok(value)
}

fn slug(value: &str) -> Result<&str> {
    let value = text(value, "slug", 63)?;

    if value.starts_with('-')
        || value.ends_with('-')
        || !value
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    {
        return Err(ApiError::invalid("slug"));
    }

    Ok(value)
}

fn features(value: Option<Value>) -> Result<Option<Value>> {
    if value.as_ref().is_some_and(|v| !v.is_object()) {
        return Err(ApiError::invalid("features"));
    }
    Ok(value)
}

fn locales(default: &str, items: &[String]) -> Result<(String, Vec<String>)> {
    let invalid = || ApiError::new(400, "INVALID_LOCALE_CONFIG", "项目语言配置不合法");

    if !(1..=100).contains(&items.len()) {
        return Err(invalid());
    }

    let default = normalize_locale(default).ok_or_else(invalid)?;
    let locales = items
        .iter()
        .map(|tag| normalize_locale(tag).ok_or_else(invalid))
        .collect::<Result<Vec<_>>>()?;

    if !locales.contains(&default) || locales.iter().collect::<HashSet<_>>().len() != locales.len()
    {
        return Err(invalid());
    }

    Ok((default, locales))
}

async fn audit(
    tx: &Transaction<'_>,
    actor: Uuid,
    org: Uuid,
    action: &str,
    target: Uuid,
    details: Value,
) -> Result<()> {
    tx.execute(
        "INSERT INTO audit_events (actor_id, organization_id, action, target_id, details)
         VALUES ($1, $2, $3, $4, $5)",
        &[&actor, &org, &action, &target, &details],
    )
    .await?;

    Ok(())
}

async fn add_channel(tx: &Transaction<'_>, project: Uuid, input: &Channel) -> Result<Uuid> {
    let slug = slug(&input.slug)?;
    let name = text(&input.name, "name", 50)?;

    let row = tx
        .query_opt(
            "INSERT INTO channels (project_id, slug, name)
             VALUES ($1, $2, $3)
             ON CONFLICT (project_id, slug) DO NOTHING
             RETURNING id",
            &[&project, &slug, &name],
        )
        .await?
        .ok_or_else(|| conflict("CHANNEL_EXISTS", "频道标识已存在"))?;

    Ok(row.try_get(0)?)
}

async fn create(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(org): Path<Uuid>,
    Json(input): Json<Project>,
) -> Reply {
    let name = text(&input.name, "name", 100)?;
    let slug = slug(&input.slug)?;

    let default = input
        .default_locale
        .or_else(|| input.locales.as_ref()?.first().cloned())
        .unwrap_or_else(|| "zh-CN".into());
    let (default, locales) = locales(
        &default,
        &input.locales.unwrap_or_else(|| vec![default.clone()]),
    )?;

    let features = features(input.features)?.unwrap_or_else(|| json!({}));
    let channels = input.channels.unwrap_or_else(|| {
        vec![Channel {
            slug: "stable".into(),
            name: "稳定版".into(),
        }]
    });

    if !(1..=10).contains(&channels.len()) {
        return Err(ApiError::invalid("channels"));
    }

    let slugs = channels
        .iter()
        .map(|v| v.slug.trim())
        .collect::<HashSet<_>>();

    if slugs.len() != channels.len() {
        return Err(ApiError::new(400, "DUPLICATE_CHANNEL", "频道标识重复"));
    }

    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    access::require(&tx, &s, org, Role::Editor).await?;

    let project: Uuid = tx
        .query_opt(
            "INSERT INTO projects (
                 organization_id, slug, name, default_locale, locales, features
             )
             VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (organization_id, slug) DO NOTHING
             RETURNING id",
            &[&org, &slug, &name, &default, &locales, &features],
        )
        .await?
        .ok_or_else(|| conflict("PROJECT_SLUG_CONFLICT", "该组织已有相同标识的项目"))?
        .try_get(0)?;

    for channel in &channels {
        add_channel(&tx, project, channel).await?;
    }

    audit(
        &tx,
        s.identity_id,
        org,
        "project.created",
        project,
        json!({
            "slug": slug,
            "name": name,
            "defaultLocale": default,
            "channels": slugs,
        }),
    )
    .await?;

    tx.commit().await?;

    Ok(Json(json!({"id": project})))
}

async fn authorize(
    tx: &Transaction<'_>,
    s: &Session,
    project: Uuid,
    role: Role,
) -> Result<(Uuid, Role)> {
    let org = tx
        .query_opt(
            "SELECT organization_id FROM projects WHERE id = $1",
            &[&project],
        )
        .await?
        .ok_or_else(project_missing)?
        .try_get(0)?;
    let membership = access::require(tx, s, org, role).await?;

    Ok((org, membership.role))
}

async fn settings(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(id): Path<Uuid>,
) -> Reply {
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    let (org, role) = authorize(&tx, &s, id, Role::Viewer).await?;

    let data = snapshot(&tx, id, org, role).await?;

    tx.commit().await?;

    Ok(Json(data))
}

async fn snapshot(tx: &Transaction<'_>, id: Uuid, org: Uuid, role: Role) -> Result<Value> {
    let row = tx
        .query_opt(
            "SELECT jsonb_build_object(
                 'id', p.id,
                 'organizationId', p.organization_id,
                 'createdAt', p.created_at,
                 'updatedAt', p.updated_at,
                 'visibility', p.visibility,
                 'revision', p.settings_revision,
                 'name', p.name,
                 'slug', p.slug,
                 'features', p.features,
                 'default_locale', p.default_locale,
                 'locales', p.locales,
                 'channels', coalesce((
                     SELECT jsonb_agg(
                         jsonb_build_object(
                             'id', id,
                             'slug', slug,
                             'name', name,
                             'createdAt', created_at,
                             'updatedAt', updated_at,
                             'revision', p.settings_revision
                         )
                         ORDER BY created_at, id
                     )
                     FROM channels
                     WHERE project_id = p.id
                 ), '[]'::jsonb),
                 'targets', coalesce((
                     SELECT jsonb_agg(to_jsonb(t) ORDER BY platform, arch, package_format)
                     FROM project_targets t
                     WHERE t.project_id = p.id
                 ), '[]'::jsonb),
                 'assignments', ARRAY(
                     SELECT jsonb_build_object(
                         'id', c.id, 'name', c.name, 'targetIds', array_agg(pt.target_id)
                     )
                     FROM policy_targets pt
                     JOIN channels c ON pt.channel_id = c.id
                     WHERE pt.project_id = p.id
                     GROUP BY c.id
                     ORDER BY c.name, c.id
                 ),
                 'usage', jsonb_build_object(
                     'announcements', ARRAY(
                         SELECT jsonb_build_object(
                             'id', a.id, 'title', t.title, 'locale', t.locale, 'state', a.state
                         )
                         FROM announcement_translations t
                         JOIN announcements a ON t.announcement_id = a.id
                         WHERE $3 AND a.project_id = p.id
                         ORDER BY a.updated_at DESC, a.id, t.locale
                     ),
                     'drafts', ARRAY(
                         SELECT jsonb_build_object(
                             'id', d.id,
                             'version', d.version,
                             'channel', c.name,
                             'locales', ARRAY(SELECT jsonb_object_keys(d.translations) ORDER BY 1)
                         )
                         FROM release_drafts d
                         JOIN channels c ON c.id = d.channel_id
                         WHERE $3 AND d.project_id = p.id
                         ORDER BY d.updated_at DESC, d.id
                     )
                 )
             )
             FROM projects p
             WHERE p.id = $1 AND organization_id = $2",
            &[&id, &org, &(role >= Role::Maintainer)],
        )
        .await?
        .ok_or_else(project_missing)?;

    Ok(row.try_get(0)?)
}

async fn change(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(id): Path<Uuid>,
    Json(input): Json<Change>,
) -> Reply {
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    let role = if matches!(&input.edit, Edit::Locales { .. }) {
        Role::Maintainer
    } else {
        Role::Editor
    };

    let (org, role) = authorize(&tx, &s, id, role).await?;

    let row = tx
        .query_opt(
            "SELECT settings_revision, default_locale, locales
             FROM projects
             WHERE id = $1 AND organization_id = $2
             FOR UPDATE",
            &[&id, &org],
        )
        .await?
        .ok_or_else(project_missing)?;

    if row.try_get::<_, i64>(0)? != input.revision {
        return Err(conflict(
            "ROW_VERSION_CONFLICT",
            "项目设置已变更，请刷新后重试",
        ));
    }

    let (action, target, mut details) = match input.edit {
        Edit::General {
            name,
            features: raw,
        } => {
            let name = text(&name, "name", 100)?;
            let patch = features(raw)?;

            tx.execute(
                "UPDATE projects SET name = $2, features = coalesce($3, features) WHERE id = $1",
                &[&id, &name, &patch],
            )
            .await?;

            (
                "project.updated",
                id,
                json!({"name": name, "featuresChanged": patch.is_some()}),
            )
        }
        Edit::Locales {
            default_locale,
            locales: items,
        } => {
            let (default, items) = locales(&default_locale, &items)?;
            let previous: Vec<String> = row.try_get(2)?;
            let removed = previous
                .into_iter()
                .filter(|v| !items.contains(v))
                .collect::<Vec<_>>();

            if !removed.is_empty()
                && tx
                    .query_opt(
                        "SELECT 1
                         FROM announcement_translations t
                         JOIN announcements a ON a.id = t.announcement_id
                         WHERE a.project_id = $1 AND t.locale = ANY($2)
                         LIMIT 1",
                        &[&id, &removed],
                    )
                    .await?
                    .is_some()
            {
                return Err(conflict("LOCALE_IN_USE", "该语言仍有公告译文，无法移除"));
            }

            if row.try_get::<_, &str>(1)? != default {
                tx.execute(
                    "UPDATE announcements
                     SET source_revision = source_revision + 1, revision = revision + 1,
                         updated_at = now()
                     WHERE project_id = $1",
                    &[&id],
                )
                .await?;

                tx.execute(
                    "UPDATE announcement_translations t
                     SET source_revision = a.source_revision
                     FROM announcements a
                     WHERE a.id = t.announcement_id AND a.project_id = $1 AND t.locale = $2",
                    &[&id, &default],
                )
                .await?;
            }

            tx.execute(
                "UPDATE projects
                 SET default_locale = $2, locales = $3, content_revision = content_revision + 1
                 WHERE id = $1",
                &[&id, &default, &items],
            )
            .await?;

            (
                "project.updated",
                id,
                json!({"defaultLocale": default, "supportedLocales": items}),
            )
        }
        Edit::AddChannel(channel) => {
            let channel_id = add_channel(&tx, id, &channel).await?;

            (
                "project.channel_created",
                channel_id,
                json!({"slug": channel.slug.trim()}),
            )
        }
        Edit::RenameChannel { id: channel, name } => {
            let name = text(&name, "name", 50)?;

            if tx
                .execute(
                    "UPDATE channels SET name = $3 WHERE project_id = $1 AND id = $2",
                    &[&id, &channel, &name],
                )
                .await?
                == 0
            {
                return Err(channel_missing());
            }

            ("project.channel_updated", channel, json!({"name": name}))
        }
        Edit::DeleteChannel { id: channel } => {
            let slug: String = tx
                .query_opt(
                    "SELECT slug FROM channels WHERE project_id = $1 AND id = $2 FOR UPDATE",
                    &[&id, &channel],
                )
                .await?
                .ok_or_else(channel_missing)?
                .try_get(0)?;

            if tx
                .query_opt(
                    "SELECT 1
                     FROM announcements
                     WHERE project_id = $1 AND $2 = ANY(scope_channels)
                     LIMIT 1",
                    &[&id, &slug],
                )
                .await?
                .is_some()
            {
                return Err(conflict("CHANNEL_HAS_ANNOUNCEMENTS", "仍有公告使用此频道"));
            }

            if tx
                .query_opt(
                    "SELECT 1 FROM channels WHERE project_id = $1 AND id <> $2 LIMIT 1",
                    &[&id, &channel],
                )
                .await?
                .is_none()
            {
                return Err(conflict("LAST_CHANNEL", "项目至少需要一个频道"));
            }

            tx.execute(
                "DELETE FROM channels WHERE project_id = $1 AND id = $2",
                &[&id, &channel],
            )
            .await
            .map_err(|e| {
                if e.code() == Some(&SqlState::FOREIGN_KEY_VIOLATION) {
                    conflict("CHANNEL_DEPLOYED", "此频道仍有发布记录")
                } else {
                    e.into()
                }
            })?;

            ("project.channel_deleted", channel, json!({"slug": slug}))
        }
        Edit::AddTarget {
            platform,
            arch,
            package_format,
            delivery,
            label,
        } => {
            if !matches!(platform.as_str(), "windows" | "linux" | "macos") {
                return Err(ApiError::invalid("platform"));
            }

            if !matches!(arch.as_str(), "x64" | "arm64" | "universal") {
                return Err(ApiError::invalid("arch"));
            }

            let format = text(&package_format, "package_format", 32)?;

            if format.starts_with('-')
                || !format
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
            {
                return Err(ApiError::invalid("package_format"));
            }

            let repo = matches!(format, "deb" | "rpm");

            if repo && (platform != "linux" || arch == "universal") {
                return Err(ApiError::invalid("arch"));
            }

            if delivery != if repo { "package_repo" } else { "direct" } {
                return Err(ApiError::invalid("delivery"));
            }

            let label = label.as_deref().map(|v| text(v, "label", 80)).transpose()?;

            let target = tx
                .query_opt(
                    "INSERT INTO project_targets (
                         project_id, platform, arch, package_format, delivery, label
                     )
                     VALUES ($1, $2, $3, $4, $5, $6)
                     ON CONFLICT (project_id, platform, arch, package_format) DO NOTHING
                     RETURNING id",
                    &[&id, &platform, &arch, &format, &delivery, &label],
                )
                .await?
                .ok_or_else(|| conflict("TARGET_EXISTS", "相同的构建目标已存在"))?
                .try_get(0)?;

            (
                "project.target_created",
                target,
                json!({
                    "platform": platform,
                    "arch": arch,
                    "packageFormat": format,
                    "delivery": delivery,
                }),
            )
        }
        Edit::RenameTarget { id: target, label } => {
            let label = label.as_deref().map(|v| text(v, "label", 80)).transpose()?;

            if tx
                .execute(
                    "UPDATE project_targets SET label = $3 WHERE project_id = $1 AND id = $2",
                    &[&id, &target, &label],
                )
                .await?
                == 0
            {
                return Err(target_missing());
            }

            ("project.target_updated", target, json!({"label": label}))
        }
        Edit::DeleteTarget { id: target } => {
            if tx
                .execute(
                    "DELETE FROM project_targets WHERE project_id = $1 AND id = $2",
                    &[&id, &target],
                )
                .await
                .map_err(|e| {
                    if e.code() == Some(&SqlState::FOREIGN_KEY_VIOLATION) {
                        conflict("TARGET_IN_USE", "该目标仍被使用")
                    } else {
                        e.into()
                    }
                })?
                == 0
            {
                return Err(target_missing());
            }

            ("project.target_deleted", target, json!({}))
        }
    };

    let revision: i64 = tx
        .query_one(
            "UPDATE projects
             SET settings_revision = settings_revision + 1
             WHERE id = $1
             RETURNING settings_revision",
            &[&id],
        )
        .await?
        .try_get(0)?;

    details["projectId"] = json!(id);
    details["revision"] = json!(revision);
    audit(&tx, s.identity_id, org, action, target, details).await?;
    let settings = snapshot(&tx, id, org, role).await?;

    tx.commit().await?;

    Ok(Json(json!({
        "id": target,
        "revision": revision,
        "settings": settings,
    })))
}

#[cfg(test)]
mod tests;
