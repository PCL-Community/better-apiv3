use super::{
    App, Reply,
    listing::{Page, Window},
};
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
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio_postgres::Transaction;
use tokio_postgres::types::Json as DbJson;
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
struct Filter {
    cursor: Option<String>,
    state: Option<String>,
    search: Option<String>,
    scope: Option<String>,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct AnnouncementRow {
    id: Uuid,
    #[schemars(extend("enum" = ["draft","published","archived"]))]
    state: String,
    revision: i64,
    pinned: bool,
    published_at: Option<DateTime<Utc>>,
    updated_at: DateTime<Utc>,
    title: Option<String>,
    translated: i64,
    coverage: i64,
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct Announcements {
    #[serde(flatten)]
    page: Page<AnnouncementRow>,
    has_any: bool,
}

async fn items(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(project): Path<Uuid>,
    Query(filter): Query<Filter>,
) -> Reply<Announcements> {
    if filter
        .state
        .as_deref()
        .is_some_and(|state| !matches!(state, "draft" | "published" | "archived"))
    {
        return Err(ApiError::invalid("state"));
    }
    let titles = match filter.scope.as_deref() {
        None | Some("full") => false,
        Some("titles") => true,
        _ => return Err(ApiError::invalid("scope")),
    };
    let search = filter.search.as_deref().unwrap_or_default().trim();
    if search.len() > 1024 || search.contains('\0') {
        return Err(ApiError::invalid("search"));
    }

    let window = Window::<Uuid>::new(
        filter.cursor.as_deref(),
        ("announcements", project, &filter.state, titles, search),
        50,
    )?;
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    require(&tx, &s, project, Role::Viewer).await?;
    let rows = tx
        .query(
            include_str!("announcements.sql"),
            &[
                &project,
                &filter.state,
                &search,
                &titles,
                &window.time,
                &window.id,
                &window.before,
                &window.take(),
            ],
        )
        .await?;
    let page = window.collect(rows)?;
    let has_any = !page.items.is_empty()
        || tx
            .query_opt(
                "SELECT 1 FROM announcements WHERE project_id=$1 LIMIT 1",
                &[&project],
            )
            .await?
            .is_some();
    tx.commit().await?;

    Ok(Json(Announcements { page, has_any }))
}

#[derive(Deserialize, Serialize, JsonSchema)]
struct VersionInfo {
    id: Uuid,
    version: String,
    version_code: i32,
    published_at: DateTime<Utc>,
    github_published_at: Option<DateTime<Utc>>,
}

#[derive(Deserialize, Serialize, JsonSchema)]
struct VersionRow {
    #[serde(flatten)]
    version: VersionInfo,
    channels: Vec<Uuid>,
}

#[derive(Serialize, JsonSchema)]
pub(super) struct VersionPage {
    items: Vec<VersionRow>,
    next_cursor: Option<Uuid>,
}

#[derive(Deserialize, Serialize, JsonSchema)]
struct IndexInfo {
    digest: String,
    channel: Uuid,
    action: Option<String>,
    published_at: DateTime<Utc>,
}

#[derive(Deserialize, Serialize, JsonSchema)]
pub(super) struct VersionDetail {
    #[serde(flatten)]
    version: VersionInfo,
    plan: Option<Uuid>,
    notes: std::collections::BTreeMap<String, String>,
    indexes: Vec<IndexInfo>,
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
) -> Reply<VersionPage> {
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
        .map(|r| r.try_get::<_, DbJson<VersionRow>>(1).map(|row| row.0))
        .collect::<Result<Vec<_>, _>>()?;
    let next = (rows.len() > 50).then(|| rows[49].get::<_, Uuid>(0));

    tx.commit().await?;

    Ok(Json(VersionPage {
        items,
        next_cursor: next,
    }))
}

async fn version(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path((project, id)): Path<(Uuid, Uuid)>,
) -> Reply<VersionDetail> {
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

    Ok(Json(row.try_get::<_, DbJson<VersionDetail>>(0)?.0))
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

#[derive(Serialize, JsonSchema)]
#[serde(untagged)]
pub(super) enum ContentChange {
    Announcement {
        #[serde(flatten)]
        version: editor::Revision,
        item: Box<editor::Announcement>,
    },
    Created {
        id: Uuid,
    },
    Issued {
        id: Uuid,
        token: String,
    },
    Done {},
}

async fn saved(
    editor: &Editor<'_, '_>,
    version: editor::Revision,
) -> Result<ContentChange, ApiError> {
    let item = Box::new(editor.announcement(version.id).await?);
    Ok(ContentChange::Announcement { version, item })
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

    async fn apply(
        self,
        editor: &Editor<'_, '_>,
    ) -> Result<(&'static str, Uuid, ContentChange), ApiError> {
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

                (
                    "announcement.created",
                    draft.id,
                    saved(editor, draft).await?,
                )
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
                ("announcement.updated", id, saved(editor, version).await?)
            }
            CopyDefault {
                id,
                revision,
                locale,
            } => (
                "announcement.translation_copied",
                id,
                saved(editor, editor.copy_default(id, revision, &locale).await?).await?,
            ),
            RemoveTranslation {
                id,
                revision,
                locale,
            } => (
                "announcement.translation_deleted",
                id,
                saved(
                    editor,
                    editor.remove_translation(id, revision, &locale).await?,
                )
                .await?,
            ),
            Publish { id, revision } => (
                "announcement.published",
                id,
                saved(editor, editor.publish(id, revision).await?).await?,
            ),
            Archive { id, revision } => (
                "announcement.archived",
                id,
                saved(editor, editor.archive(id, revision).await?).await?,
            ),
            DeleteDraft { id, revision } => {
                editor.delete_draft(id, revision).await?;
                ("announcement.deleted", id, ContentChange::Done {})
            }
            CreateService { slug, settings } => {
                let id = editor.create_service(&slug, &settings).await?;
                ("lobby.service_created", id, ContentChange::Created { id })
            }
            UpdateService { id, settings } => {
                editor.update_service(id, &settings).await?;
                ("lobby.service_updated", id, ContentChange::Done {})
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

                ("lobby.service_updated", id, ContentChange::Done {})
            }
            DeleteService { id } => {
                editor.delete_service(id).await?;
                ("lobby.service_deleted", id, ContentChange::Done {})
            }
            IssueCredential {
                service,
                expires_at,
            } => {
                let created = editor.issue_credential(service, expires_at).await?;

                (
                    "lobby.credential_issued",
                    created.id,
                    ContentChange::Issued {
                        id: created.id,
                        token: created.token,
                    },
                )
            }
            RevokeCredential {
                service,
                credential,
            } => {
                editor.revoke_credential(service, credential).await?;
                (
                    "lobby.credential_revoked",
                    credential,
                    ContentChange::Done {},
                )
            }
        })
    }
}

async fn change(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(project): Path<Uuid>,
    Json(data): Json<Change>,
) -> Reply<ContentChange> {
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

    let (action, target, body) = data.apply(&editor).await?;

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
