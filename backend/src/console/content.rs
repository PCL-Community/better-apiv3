use super::{App, Reply};
use crate::{
    access::{self, Role},
    content::editor::{self, Editor, Schedule, ServiceSettings, Translation},
    http::ApiError,
    identity::Session,
};
use axum::{
    Extension, Json, Router,
    extract::{Path, Query, State},
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio_postgres::Transaction;
use uuid::Uuid;

pub(super) fn routes() -> Router<App> {
    Router::new()
        .route("/control/projects/{id}/content", post(change))
        .route("/control/projects/{id}/announcements", get(items))
        .route("/control/projects/{id}/announcements/{item}", get(detail))
        .route("/control/projects/{id}/versions", get(versions))
        .route("/control/projects/{id}/versions/{item}", get(version))
        .route("/control/projects/{id}/lobby", get(lobby))
        .route(
            "/control/projects/{id}/lobby/{service}/credentials",
            get(credentials),
        )
}

pub(super) async fn require(
    tx: &Transaction<'_>,
    s: &Session,
    project: Uuid,
    role: Role,
) -> Result<Uuid, ApiError> {
    let missing = || ApiError::new(404, "PROJECT_NOT_FOUND", "项目不存在");

    let org: Uuid = tx
        .query_opt(
            "SELECT organization_id FROM projects WHERE id = $1",
            &[&project],
        )
        .await?
        .ok_or_else(missing)?
        .try_get(0)?;

    access::require(tx, s, org, role).await?;

    tx.query_opt(
        "SELECT id FROM projects WHERE id = $1 AND organization_id = $2 FOR KEY SHARE",
        &[&project, &org],
    )
    .await?
    .ok_or_else(missing)?;

    Ok(org)
}

#[derive(Deserialize)]
struct Page {
    cursor: Option<Uuid>,
    state: Option<String>,
    search: Option<String>,
}

async fn items(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(project): Path<Uuid>,
    Query(page): Query<Page>,
) -> Reply {
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    require(&tx, &s, project, Role::Viewer).await?;

    if page
        .state
        .as_deref()
        .is_some_and(|state| !matches!(state, "draft" | "published" | "archived"))
    {
        return Err(ApiError::invalid("state"));
    }

    let search = page.search.as_deref().unwrap_or_default().trim();

    if search.len() > 1024 {
        return Err(ApiError::invalid("search"));
    }

    let rows = tx
        .query(
            "SELECT a.id, a.state, a.revision, a.pinned, a.published_at, t.title, a.updated_at,
                    (
                        SELECT count(*) FROM announcement_translations b
                        WHERE b.announcement_id = a.id AND b.locale = ANY(p.locales)
                          AND b.reviewed_at IS NOT NULL
                          AND b.source_revision = a.source_revision
                    ),
                    coalesce((
                        SELECT jsonb_agg(
                            jsonb_build_object('locale', b.locale, 'title', b.title)
                            ORDER BY b.locale
                        )
                        FROM announcement_translations b
                        WHERE b.announcement_id = a.id AND b.locale = ANY(p.locales)
                    ), '[]')
             FROM announcements a
             JOIN projects p ON p.id = a.project_id
             LEFT JOIN announcement_translations t ON t.announcement_id = a.id
                 AND t.locale = p.default_locale
             WHERE a.project_id = $1
               AND ($2::uuid IS NULL OR (a.updated_at, a.id) < (
                   SELECT updated_at, id FROM announcements
                   WHERE project_id = $1 AND id = $2
               ))
               AND ($3::text IS NULL OR a.state = $3)
               AND ($4 = '' OR EXISTS (
                   SELECT 1 FROM announcement_translations b
                   WHERE b.announcement_id = a.id
                     AND (
                         strpos(lower(b.title), lower($4)) > 0
                         OR strpos(lower(b.body_markdown), lower($4)) > 0
                     )
               ))
             ORDER BY a.updated_at DESC, a.id DESC
             LIMIT 51",
            &[&project, &page.cursor, &page.state, &search],
        )
        .await?;

    let items = rows
        .iter()
        .take(50)
        .map(|r| {
            json!({
                "id": r.get::<_, Uuid>(0),
                "state": r.get::<_, &str>(1),
                "revision": r.get::<_, i64>(2),
                "pinned": r.get::<_, bool>(3),
                "published_at": r.get::<_, Option<DateTime<Utc>>>(4),
                "title": r.get::<_, Option<&str>>(5),
                "updated_at": r.get::<_, DateTime<Utc>>(6),
                "translated": r.get::<_, i64>(7),
                "translations": r.get::<_, Value>(8),
            })
        })
        .collect::<Vec<_>>();
    let next = (rows.len() > 50).then(|| rows[49].get::<_, Uuid>(0));

    tx.commit().await?;

    Ok(Json(json!({"items": items, "next_cursor": next})))
}

#[derive(Deserialize)]
struct Versions {
    cursor: Option<Uuid>,
    channel: Option<Uuid>,
    search: Option<String>,
}

async fn versions(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(project): Path<Uuid>,
    Query(filter): Query<Versions>,
) -> Reply {
    let search = filter.search.as_deref().unwrap_or_default().trim();

    if search.len() > 256 {
        return Err(ApiError::invalid("search"));
    }

    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    require(&tx, &s, project, Role::Viewer).await?;

    let rows = tx
        .query(
            "SELECT r.id, jsonb_build_object(
                 'id', r.id,
                 'version', r.version,
                 'version_code', r.version_code,
                 'published_at', r.published_at,
                 'github_published_at', r.github_published_at,
                 'channels', coalesce((
                     SELECT jsonb_agg(DISTINCT i.channel_id)
                     FROM release_indexes i
                     WHERE i.project_id = $1 AND i.release_id = r.id
                       AND i.published_at IS NOT NULL
                 ), '[]')
             )
             FROM release_descriptions r
             WHERE r.project_id = $1 AND r.published_at IS NOT NULL
               AND ($2::uuid IS NULL OR (r.published_at, r.id) < (
                   SELECT published_at, id FROM release_descriptions
                   WHERE id = $2 AND project_id = $1
               ))
               AND ($3::uuid IS NULL OR EXISTS (
                   SELECT 1 FROM release_indexes i
                   WHERE i.project_id = $1 AND i.channel_id = $3
                     AND i.release_id = r.id AND i.published_at IS NOT NULL
               ))
               AND strpos(lower(r.version), lower($4)) > 0
             ORDER BY r.published_at DESC, r.id DESC
             LIMIT 51",
            &[&project, &filter.cursor, &filter.channel, &search],
        )
        .await?;

    let items = rows
        .iter()
        .take(50)
        .map(|r| r.get::<_, Value>(1))
        .collect::<Vec<_>>();
    let next = (rows.len() > 50).then(|| rows[49].get::<_, Uuid>(0));

    tx.commit().await?;

    Ok(Json(json!({"items": items, "next_cursor": next})))
}

async fn version(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path((project, id)): Path<(Uuid, Uuid)>,
) -> Reply {
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    require(&tx, &s, project, Role::Viewer).await?;

    let row = tx
        .query_opt(
            "SELECT jsonb_build_object(
                 'id', r.id,
                 'version', r.version,
                 'version_code', r.version_code,
                 'published_at', r.published_at,
                 'github_published_at', r.github_published_at,
                 'plan', (
                     SELECT id FROM release_plans
                     WHERE release_id = r.id AND action = 'publish'
                 ),
                 'notes', coalesce((
                     SELECT jsonb_object_agg(n.locale, n.markdown)
                     FROM release_notes n
                     WHERE n.release_id = r.id
                 ), '{}'),
                 'indexes', coalesce((
                     SELECT jsonb_agg(
                         jsonb_build_object(
                             'digest', i.digest,
                             'channel', i.channel_id,
                             'action', h.action,
                             'published_at', i.published_at
                         )
                         ORDER BY i.published_at DESC, i.digest
                     )
                     FROM release_indexes i
                     LEFT JOIN channel_heads h ON h.channel_id = i.channel_id
                         AND h.index_digest = i.digest
                     WHERE i.project_id = $1 AND i.release_id = r.id
                       AND i.published_at IS NOT NULL
                 ), '[]')
             )
             FROM release_descriptions r
             WHERE r.project_id = $1 AND r.id = $2 AND r.published_at IS NOT NULL",
            &[&project, &id],
        )
        .await?
        .ok_or_else(|| ApiError::new(404, "RELEASE_NOT_FOUND", "版本不存在"))?;

    tx.commit().await?;

    Ok(Json(row.try_get(0)?))
}

async fn detail(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path((project, item)): Path<(Uuid, Uuid)>,
) -> Reply<editor::Announcement> {
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    require(&tx, &s, project, Role::Viewer).await?;

    let result = Editor::lock(&tx, project).await?.announcement(item).await?;

    tx.commit().await?;

    Ok(Json(result))
}

#[derive(Serialize, schemars::JsonSchema)]
pub(super) struct Lobby {
    services: Vec<editor::LobbyService>,
    health: crate::content::lobby::Health,
}

async fn lobby(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(project): Path<Uuid>,
) -> Reply<Lobby> {
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    require(&tx, &s, project, Role::Viewer).await?;

    let services = Editor::lock(&tx, project).await?.services().await?;
    let (_, health) = crate::content::lobby::health(&*tx, project).await?;

    tx.commit().await?;

    Ok(Json(Lobby { services, health }))
}

#[derive(Serialize, schemars::JsonSchema)]
pub(super) struct Credentials {
    credentials: Vec<editor::Credential>,
}

async fn credentials(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path((project, service)): Path<(Uuid, Uuid)>,
) -> Reply<Credentials> {
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    require(&tx, &s, project, Role::Maintainer).await?;

    let list = Editor::lock(&tx, project)
        .await?
        .credentials(service)
        .await?;

    tx.commit().await?;

    Ok(Json(Credentials { credentials: list }))
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
#[schemars(rename = "ChangeContent")]
pub(super) enum Change {
    CreateAnnouncement {
        settings: Schedule,
        translation: Option<Translation>,
    },
    SaveAnnouncement {
        id: Uuid,
        revision: i64,
        settings: Option<Schedule>,
        translation: Option<Translation>,
    },
    CopyDefault {
        id: Uuid,
        revision: i64,
        locale: String,
    },
    RemoveTranslation {
        id: Uuid,
        revision: i64,
        locale: String,
    },
    Publish {
        id: Uuid,
        revision: i64,
    },
    Archive {
        id: Uuid,
        revision: i64,
    },
    DeleteDraft {
        id: Uuid,
        revision: i64,
    },
    CreateService {
        slug: String,
        settings: ServiceSettings,
    },
    UpdateService {
        id: Uuid,
        settings: ServiceSettings,
    },
    SetService {
        id: Uuid,
        critical: Option<bool>,
        maintenance: Option<bool>,
    },
    DeleteService {
        id: Uuid,
    },
    IssueCredential {
        service: Uuid,
        expires_at: Option<DateTime<Utc>>,
    },
    RevokeCredential {
        service: Uuid,
        credential: Uuid,
    },
}

impl Change {
    fn role(&self) -> Role {
        match self {
            Self::Publish { .. }
            | Self::Archive { .. }
            | Self::IssueCredential { .. }
            | Self::RevokeCredential { .. } => Role::Maintainer,
            _ => Role::Editor,
        }
    }

    async fn apply(self, editor: &Editor<'_, '_>) -> Result<(&'static str, Uuid, Value), ApiError> {
        use Change::*;

        Ok(match self {
            CreateAnnouncement {
                settings,
                translation,
            } => {
                let mut draft = editor.create_announcement(&settings).await?;

                if let Some(t) = translation {
                    draft = editor
                        .save_announcement(draft.id, draft.revision, None, Some(t))
                        .await?;
                }

                ("announcement.created", draft.id, json!(draft))
            }
            SaveAnnouncement {
                id,
                revision,
                settings,
                translation,
            } => {
                let version = editor
                    .save_announcement(id, revision, settings.as_ref(), translation)
                    .await?;
                ("announcement.updated", id, json!(version))
            }
            CopyDefault {
                id,
                revision,
                locale,
            } => (
                "announcement.translation_copied",
                id,
                json!(editor.copy_default(id, revision, &locale).await?),
            ),
            RemoveTranslation {
                id,
                revision,
                locale,
            } => (
                "announcement.translation_deleted",
                id,
                json!(editor.remove_translation(id, revision, &locale).await?),
            ),
            Publish { id, revision } => (
                "announcement.published",
                id,
                json!(editor.publish(id, revision).await?),
            ),
            Archive { id, revision } => (
                "announcement.archived",
                id,
                json!(editor.archive(id, revision).await?),
            ),
            DeleteDraft { id, revision } => {
                editor.delete_draft(id, revision).await?;
                ("announcement.deleted", id, json!({}))
            }
            CreateService { slug, settings } => {
                let id = editor.create_service(&slug, &settings).await?;
                ("lobby.service_created", id, json!({"id": id}))
            }
            UpdateService { id, settings } => {
                editor.update_service(id, &settings).await?;
                ("lobby.service_updated", id, json!({}))
            }
            SetService {
                id,
                critical,
                maintenance,
            } => {
                if critical.is_none() && maintenance.is_none() {
                    return Err(ApiError::invalid("settings"));
                }

                let mut settings = editor
                    .services()
                    .await?
                    .into_iter()
                    .find(|s| s.id == id)
                    .ok_or_else(|| ApiError::new(404, "LOBBY_SERVICE_NOT_FOUND", "服务不存在"))?
                    .settings;

                if let Some(value) = critical {
                    settings.critical = value;
                }

                if let Some(value) = maintenance {
                    settings.maintenance = value;
                }

                editor.update_service(id, &settings).await?;

                ("lobby.service_updated", id, json!({}))
            }
            DeleteService { id } => {
                editor.delete_service(id).await?;
                ("lobby.service_deleted", id, json!({}))
            }
            IssueCredential {
                service,
                expires_at,
            } => {
                let created = editor.issue_credential(service, expires_at).await?;

                (
                    "lobby.credential_issued",
                    created.id,
                    json!({"id": created.id, "token": created.token}),
                )
            }
            RevokeCredential {
                service,
                credential,
            } => {
                editor.revoke_credential(service, credential).await?;
                ("lobby.credential_revoked", credential, json!({}))
            }
        })
    }
}

async fn change(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(project): Path<Uuid>,
    Json(data): Json<Change>,
) -> Reply {
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    let org = require(&tx, &s, project, data.role()).await?;
    let editor = Editor::lock(&tx, project).await?;

    let mut details = json!({"projectId": project});
    let mut translation = None;
    let mut main = true;

    match &data {
        Change::SaveAnnouncement {
            translation: Some(t),
            settings,
            ..
        } => {
            translation = Some(json!({
                "projectId": project,
                "locale": t.locale,
                "reviewed": t.reviewed,
            }));

            main = settings.is_some();
        }
        Change::CopyDefault { locale, .. } | Change::RemoveTranslation { locale, .. } => {
            details["locale"] = json!(locale)
        }
        Change::IssueCredential {
            service,
            expires_at,
        } => {
            details["serviceId"] = json!(service);
            details["expiresAt"] = json!(expires_at);
        }
        Change::RevokeCredential { service, .. } => details["serviceId"] = json!(service),
        _ => {}
    }

    let (action, target, mut body) = data.apply(&editor).await?;

    if action.starts_with("announcement.") && action != "announcement.deleted" {
        body["item"] = json!(editor.announcement(target).await?);
    }

    for (action, metadata) in translation
        .map(|t| ("announcement.translation_updated", t))
        .into_iter()
        .chain(main.then_some((action, details)))
    {
        tx.execute(
            "INSERT INTO audit_events (actor_id, organization_id, action, target_id, details)
             VALUES ($1, $2, $3, $4, $5)",
            &[&s.identity_id, &org, &action, &target, &metadata],
        )
        .await?;
    }

    tx.commit().await?;

    Ok(Json(body))
}
