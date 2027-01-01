use super::{App, Reply, actions::Action, content::require, release_settings::ReleaseSettings};
use crate::publication::trust;
use crate::{
    access::Role,
    http::ApiError,
    identity::Session,
    passkeys::{Level, Step, sudo},
    release::{
        self,
        github::{BranchList, Connection, RepositoryList},
        model::{Policy, Source},
        plans::{self, Draft, Publish},
        settings::{self, SignerKey},
    },
};
use axum::{
    Extension, Json, Router,
    extract::{Path, State},
    routing::{get, post},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio_postgres::Transaction;
use uuid::Uuid;

pub(super) fn routes() -> Router<App> {
    Router::new()
        .route(
            "/control/projects/{id}/release-settings",
            get(context).post(change),
        )
        .route("/control/projects/{id}/delegation", post(export))
        .route("/control/projects/{id}/release-ref", get(current_ref))
        .route("/control/projects/{id}/protected-branches", post(branches))
        .route(
            "/control/projects/{id}/repositories",
            get(repositories).post(inspect),
        )
        .route("/control/projects/{id}/drafts", post(edit_draft))
        .route("/control/projects/{id}/drafts/{draft}", get(read_draft))
        .route("/control/projects/{id}/proposals", post(propose))
        .route(
            "/control/projects/{id}/plans",
            get(super::release_list::list).post(publish),
        )
        .route(
            "/control/projects/{id}/plans/{plan}",
            get(super::release_detail::detail).post(command),
        )
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[schemars(rename = "ExportDelegation")]
pub(super) struct Export {
    expires_at: chrono::DateTime<chrono::Utc>,
}

async fn export(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(project): Path<Uuid>,
    Json(input): Json<Export>,
) -> Reply<trust::PolicyFile> {
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    require(&tx, &s, project, Role::Owner).await?;

    let value = trust::export(&*tx, project, input.expires_at).await?;

    tx.commit().await?;
    Ok(Json(value))
}

async fn context(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(project): Path<Uuid>,
) -> Reply<ReleaseSettings> {
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    let org = require(&tx, &s, project, Role::Viewer).await?;
    let role = crate::access::require(&tx, &s, org, Role::Viewer)
        .await?
        .role;

    let mut data = settings::context(&tx, project, s.identity_id).await?;
    super::channel::describe(&tx, project, role, &mut data).await?;

    let policies = if role == Role::Owner {
        let items = match trust::policies(&*tx, project).await {
            Ok(items) => items,
            Err(err)
                if matches!(
                    err.code(),
                    "SIGNER_NOT_CONFIGURED" | "DISTRIBUTION_NOT_CONFIGURED"
                ) =>
            {
                data["policyError"] = json!(err.code());
                Vec::new()
            }
            Err(err) => return Err(err),
        };
        data["policies"] = json!(items);
        items
    } else {
        Vec::new()
    };
    data["trust"] = trust::summary(&*tx, project, &policies).await?;

    let delivery = crate::publication::delivery::load(&*tx, project).await?.1;
    if let Some(channels) = data["channels"].as_array_mut() {
        for channel in channels.iter_mut().filter(|c| !c["policy"].is_null()) {
            let policy = release::decode(channel["policy"].clone())?;
            channel["delivery"] = json!(delivery.clone().for_policy(&policy));
        }
    }

    if let Some(repos) = data["repositories"].as_array_mut() {
        repos.retain(|r| {
            r.as_str().is_some_and(|kind| {
                delivery.key(kind).is_ok() && (kind != "rpm" || delivery.key("rpm-package").is_ok())
            })
        });
    }

    data["sparkle"] = json!(
        delivery.feed().is_ok()
            && delivery.key("archive").is_ok()
            && delivery
                .keys
                .iter()
                .filter(|k| k.usage == "sparkle")
                .count()
                == 2
    );

    tx.commit().await?;

    data["install"] = json!(c.git.as_ref().map(|v| v.install_urls()));
    data["publicBaseUrl"] = json!(c.config.release.as_ref().map(|cfg| &cfg.public_base_url));
    data["githubId"] = json!(s.github_id);

    Ok(Json(release::decode(data)?))
}

async fn current_ref(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(project): Path<Uuid>,
) -> Reply {
    check(&c, &s, project, Role::Maintainer).await?;
    let git = c.git.as_ref().ok_or_else(release::unavailable)?;

    let source = settings::source(&**c.db.get().await?, project).await?;
    let commit = git.head(&source).await?;
    git.verify_workflows(&source, &commit).await?;
    check(&c, &s, project, Role::Maintainer).await?;

    Ok(Json(json!({"commit": commit})))
}

async fn check(c: &App, s: &Session, project: Uuid, role: Role) -> Result<(), ApiError> {
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    require(&tx, s, project, role).await?;

    tx.commit().await?;
    Ok(())
}

async fn repositories(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(project): Path<Uuid>,
) -> Reply<RepositoryList> {
    check(&c, &s, project, Role::Owner).await?;
    let git = c.git.as_ref().ok_or_else(release::unavailable)?;
    let data = tokio::time::timeout(std::time::Duration::from_secs(20), git.options(s.github_id))
        .await
        .map_err(|_| release::unavailable())??;
    check(&c, &s, project, Role::Owner).await?;

    Ok(Json(data))
}

#[derive(Deserialize, schemars::JsonSchema)]
pub(super) struct Repo {
    repository: String,
}

async fn branches(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(project): Path<Uuid>,
    Json(input): Json<Repo>,
) -> Reply<BranchList> {
    check(&c, &s, project, Role::Owner).await?;

    let result = c
        .git
        .as_ref()
        .ok_or_else(release::unavailable)?
        .branches(&input.repository, s.github_id)
        .await?;
    check(&c, &s, project, Role::Owner).await?;

    Ok(Json(result))
}

async fn inspect(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(project): Path<Uuid>,
    Json(input): Json<Connection>,
) -> Reply<Source> {
    check(&c, &s, project, Role::Owner).await?;

    let profile = c
        .git
        .as_ref()
        .ok_or_else(release::unavailable)?
        .inspect(&input, s.github_id)
        .await?;
    check(&c, &s, project, Role::Owner).await?;

    Ok(Json(profile))
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(
    deny_unknown_fields,
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub(super) enum SettingsEdit {
    Channel {
        settings: Box<super::channel::ChannelEdit>,
    },
    Delegation {
        registration: Box<trust::Registration>,
    },
    Bind {
        revision: i64,
        project_revision: i64,
        profile: Box<Source>,
    },
    Policy {
        revision: i64,
        channel: Uuid,
        policy: Box<Policy>,
    },
    Keys {
        channel: Uuid,
        epoch: i64,
        keys: Box<[SignerKey; 2]>,
    },
    Device {
        label: String,
        spki: String,
        channels: Vec<Uuid>,
        github_id: Option<i64>,
    },
    Revoke {
        device: Uuid,
    },
}

fn source_change(current: &Source, next: &Source) -> Level {
    if current.repository_id != next.repository_id
        || current.owner_id != next.owner_id
        || current.repository != next.repository
        || current.branch != next.branch
        || current.github != next.github
        || current.workflows != next.workflows
        || current.descriptor.build != next.descriptor.build
        || current.descriptor.channels != next.descriptor.channels
        || current.follow_up_inputs != next.follow_up_inputs
    {
        return Level::Sensitive;
    }

    Level::Normal
}

impl SettingsEdit {
    async fn level(&self, tx: &Transaction<'_>, project: Uuid) -> Result<Level, ApiError> {
        match self {
            Self::Channel { settings } => settings.level(tx, project).await,
            Self::Policy {
                revision,
                channel,
                policy,
            } => super::channel::policy_level(tx, project, *channel, *revision, policy).await,
            Self::Bind {
                revision,
                project_revision,
                profile,
            } => {
                let current = tx
                    .query_one(
                        "SELECT p.settings_revision, COALESCE(s.revision, 0) AS revision, s.profile, EXISTS (
                             SELECT FROM channel_policies WHERE project_id = $1 AND enabled
                         ) AS disables_channels
                         FROM projects p LEFT JOIN release_sources s ON s.project_id = p.id
                         WHERE p.id = $1",
                        &[&project],
                    )
                    .await?;

                if current.get::<_, i64>("revision") != *revision
                    || current.get::<_, i64>("settings_revision") != *project_revision
                {
                    return Err(release::conflict(
                        "ROW_VERSION_CONFLICT",
                        "发布设置已变更，请重新确认",
                    ));
                }

                match current.get::<_, Option<Value>>("profile") {
                    Some(previous) if !current.get::<_, bool>("disables_channels") => {
                        Ok(source_change(&release::decode(previous)?, profile))
                    }
                    _ => Ok(Level::Sensitive),
                }
            }
            Self::Delegation { .. }
            | Self::Keys { .. }
            | Self::Device { .. }
            | Self::Revoke { .. } => Ok(Level::Critical),
        }
    }
}

async fn change(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(project): Path<Uuid>,
    Json(data): Json<Action<SettingsEdit>>,
) -> Reply {
    let (name, role) = match &data.edit {
        SettingsEdit::Channel { .. } => ("release.policy", Role::Owner),
        SettingsEdit::Delegation { .. } => ("release.delegation", Role::Owner),
        SettingsEdit::Bind { .. } => ("release.repository", Role::Owner),
        SettingsEdit::Policy { .. } => ("release.policy", Role::Owner),
        SettingsEdit::Keys { .. } => ("release.keys", Role::Owner),
        SettingsEdit::Device { .. } => ("release.device", Role::Owner),
        SettingsEdit::Revoke { .. } => ("release.device_revoked", Role::Owner),
    };

    let level = {
        let mut db = c.db.get().await?;
        let tx = db.transaction().await?;
        require(&tx, &s, project, role).await?;
        let level = data.edit.level(&tx, project).await?;
        tx.commit().await?;
        level
    };

    let auth = match data.authorize(&c, &s, project, name, role, level).await? {
        Step::Confirm(options) => return super::actions::confirmation(options, level, &c),
        Step::Ready(approval) => approval,
    };

    if let SettingsEdit::Bind { profile, .. } = &data.edit {
        let input = Connection {
            repository: profile.repository.clone(),
            branch: profile.branch.clone(),
            github: profile.github,
        };

        let observed = c
            .git
            .as_ref()
            .ok_or_else(release::unavailable)?
            .inspect(&input, s.github_id)
            .await?;

        if observed != **profile {
            return Err(release::conflict(
                "BUILD_PROFILE_CHANGED",
                "仓库信息已变化，请重新检查",
            ));
        }
    }

    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;

    if level == Level::Critical
        && matches!(
            data.edit,
            SettingsEdit::Device { .. }
                | SettingsEdit::Revoke { .. }
                | SettingsEdit::Channel { .. }
        )
    {
        // Serialize device grants and revocations with sudo issuance before acquiring session locks.
        tx.query_opt(
            "SELECT o.id FROM organizations o JOIN projects p ON p.organization_id = o.id
             WHERE p.id = $1 FOR UPDATE OF o",
            &[&project],
        )
        .await?
        .ok_or_else(release::missing)?;
    }

    let (org, _) = auth.consume(&tx, &s).await?;

    if data.edit.level(&tx, project).await? != level {
        return Err(release::conflict(
            "ROW_VERSION_CONFLICT",
            "发布设置已变更，请重新确认",
        ));
    }

    let target = match data.edit {
        SettingsEdit::Channel { settings } => settings.save(&tx, project, org).await?,
        SettingsEdit::Delegation { registration } => {
            trust::register(&tx, project, *registration).await?;
            project
        }
        SettingsEdit::Bind {
            revision, profile, ..
        } => {
            settings::bind(&tx, project, revision, &profile).await?;
            project
        }
        SettingsEdit::Policy {
            revision,
            channel,
            policy,
        } => {
            settings::policy(&tx, project, channel, revision, &policy).await?;
            channel
        }
        SettingsEdit::Keys {
            channel,
            epoch,
            keys,
        } => {
            settings::enroll_keys(&tx, project, channel, epoch, &keys).await?;
            channel
        }
        SettingsEdit::Device {
            label,
            spki,
            channels,
            github_id,
        } => {
            let actor = tx
                .query_opt(
                    "SELECT i.id FROM identities i
                     JOIN organization_access a ON a.identity_id = i.id
                     WHERE i.github_id = $1
                       AND a.organization_id = $2
                       AND a.effective >= 'maintainer'",
                    &[&github_id.unwrap_or(s.github_id), &org],
                )
                .await?
                .ok_or_else(|| release::invalid("githubId"))?
                .get(0);

            let id = settings::add_device(&tx, project, actor, &label, &spki, &channels).await?;
            sudo::revoke_access(&tx, org, &[actor]).await?;
            id
        }
        SettingsEdit::Revoke { device } => {
            let actor = tx
                .query_opt(
                    "UPDATE release_devices SET revoked_at = clock_timestamp()
                 WHERE project_id = $1 AND id = $2 AND revoked_at IS NULL
                 RETURNING identity_id",
                    &[&project, &device],
                )
                .await?
                .ok_or_else(release::missing)?
                .get(0);

            sudo::revoke_access(&tx, org, &[actor]).await?;
            device
        }
    };

    tx.execute(
        "UPDATE projects SET settings_revision = settings_revision + 1 WHERE id = $1",
        &[&project],
    )
    .await?;

    tx.execute(
        "INSERT INTO audit_events (actor_id, organization_id, action, target_id, details)
         VALUES ($1, $2, $3, $4, $5)",
        &[
            &s.identity_id,
            &org,
            &name,
            &target,
            &json!({"project": project}),
        ],
    )
    .await?;

    tx.commit().await?;
    Ok(Json(json!({"status": "ready", "id": target})))
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum DraftEdit {
    Save { draft: Draft },
    Delete { id: Uuid, revision: i64 },
}

async fn edit_draft(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(project): Path<Uuid>,
    Json(data): Json<DraftEdit>,
) -> Reply {
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    let org = require(&tx, &s, project, Role::Maintainer).await?;

    let (id, revision, action) = match data {
        DraftEdit::Save { draft } => {
            let revision = plans::save(&tx, project, s.identity_id, &draft).await?;
            (draft.id, revision, "draft.saved")
        }
        DraftEdit::Delete { id, revision } => {
            plans::discard(&tx, project, id, revision).await?;
            (id, revision, "draft.deleted")
        }
    };

    tx.execute(
        "INSERT INTO audit_events (actor_id, organization_id, action, target_id, details)
         VALUES ($1, $2, $3, $4, $5)",
        &[
            &s.identity_id,
            &org,
            &action,
            &id,
            &json!({"project": project, "revision": revision}),
        ],
    )
    .await?;

    tx.commit().await?;
    Ok(Json(json!({"id": id, "revision": revision})))
}

async fn read_draft(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path((project, id)): Path<(Uuid, Uuid)>,
) -> Reply<Draft> {
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    require(&tx, &s, project, Role::Maintainer).await?;

    let draft = plans::draft(&*tx, project, id).await?;

    tx.commit().await?;
    Ok(Json(draft))
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct Proposal {
    draft: Uuid,
    revision: i64,
}

async fn propose(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(project): Path<Uuid>,
    Json(input): Json<Proposal>,
) -> Reply {
    check(&c, &s, project, Role::Maintainer).await?;
    let git = c.git.as_ref().ok_or_else(release::unavailable)?;
    let body = plans::prepare(&c.db, git, &s, project, input.draft, input.revision).await?;
    Ok(Json(json!({"body": body})))
}

async fn publish(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(project): Path<Uuid>,
    Json(data): Json<Action<Publish>>,
) -> Reply {
    let auth = match data
        .authorize(
            &c,
            &s,
            project,
            "release.publish",
            Role::Maintainer,
            Level::Normal,
        )
        .await?
    {
        Step::Confirm(options) => return super::actions::confirmation(options, Level::Normal, &c),
        Step::Ready(approval) => approval,
    };

    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    let (_, access) = auth.consume(&tx, &s).await?;

    let id = plans::publish(
        &tx,
        &c.config.worker,
        project,
        s.identity_id,
        access,
        &data.edit,
    )
    .await?;

    tx.commit().await?;
    Ok(Json(json!({"status": "ready", "id": id})))
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "ReleaseCommand")]
pub(super) struct Command {
    id: Uuid,
    revision: i64,
    action: String,
}

async fn command(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path((project, id)): Path<(Uuid, Uuid)>,
    Json(data): Json<Action<Command>>,
) -> Reply {
    if id != data.edit.id {
        return Err(release::invalid("id"));
    }

    let auth = match data
        .authorize(
            &c,
            &s,
            project,
            "release.command",
            Role::Maintainer,
            Level::Normal,
        )
        .await?
    {
        Step::Confirm(options) => return super::actions::confirmation(options, Level::Normal, &c),
        Step::Ready(approval) => approval,
    };

    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    let (org, _) = auth.consume(&tx, &s).await?;

    let target = if data.edit.action == "pause" {
        crate::publication::maintenance::pause(
            &tx,
            &c.config.worker,
            project,
            id,
            data.edit.revision,
            s.identity_id,
        )
        .await?
    } else {
        release::runner::command(
            &tx,
            &c.config.worker,
            project,
            id,
            data.edit.revision,
            &data.edit.action,
        )
        .await?;

        id
    };

    tx.execute(
        "INSERT INTO audit_events (actor_id, organization_id, action, target_id, details)
         VALUES ($1, $2, $3, $4, $5)",
        &[
            &s.identity_id,
            &org,
            &format!("release.{}", data.edit.action),
            &id,
            &json!({"project": project, "revision": data.edit.revision}),
        ],
    )
    .await?;

    tx.commit().await?;
    Ok(Json(json!({"status": "ready", "id": target})))
}
