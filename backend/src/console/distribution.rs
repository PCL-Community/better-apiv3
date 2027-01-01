use super::{
    App, Reply,
    actions::Action,
    content::require,
    distribution_lists::{Format, feeds, memberships, packages, pointers, publications, status},
    listing::{Page, Window},
};
use crate::{
    access::Role,
    identity::Session,
    passkeys::{Level, Step},
    publication::{
        delivery::{self, Enroll, Settings},
        trust,
    },
    release::{self, settings},
    signer::verify::Scope,
};
use axum::{
    Extension, Json, Router,
    extract::{Path, Query, State},
    http::header,
    response::{IntoResponse, Response},
    routing::get,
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
        .route(
            "/control/projects/{id}/distribution",
            get(get_all).post(change),
        )
        .route("/control/projects/{id}/distribution/keys", get(keys))
        .route(
            "/control/projects/{id}/distribution/key-history",
            get(key_history),
        )
        .route(
            "/control/projects/{id}/distribution/delivery",
            get(repository_delivery),
        )
        .route("/control/projects/{id}/signer-scope/{channel}", get(export))
        .route(
            "/control/projects/{id}/distribution/packages",
            get(packages),
        )
        .route(
            "/control/projects/{id}/distribution/publications",
            get(publications),
        )
        .route(
            "/control/projects/{id}/distribution/channels/{channel}/pointers",
            get(pointers),
        )
        .route(
            "/control/projects/{id}/distribution/channels/{channel}/packages",
            get(memberships),
        )
        .route("/control/projects/{id}/distribution/sparkle", get(feeds))
        .route(
            "/control/projects/{id}/distribution/sparkle-status",
            get(status),
        )
        .route(
            "/control/projects/{id}/distribution/sparkle/{digest}",
            get(xml),
        )
}

async fn export(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path((project, channel)): Path<(Uuid, Uuid)>,
) -> Reply<Scope> {
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    let org = require(&tx, &s, project, Role::Owner).await?;
    let (_, bundle, authority) = trust::current(&*tx, project, channel).await?;
    let snapshot = settings::snapshot(&*tx, project, channel).await?;

    let row = tx
        .query_one(
            "SELECT
                 o.slug,
                 ARRAY (
                     SELECT DISTINCT d.spki FROM release_devices d
                     JOIN device_channels c ON d.id = c.device_id
                     JOIN organization_access a ON a.identity_id = d.identity_id
                       AND a.organization_id = o.id
                       AND a.effective >= 'maintainer'
                     WHERE c.channel_id = $2 AND d.revoked_at IS NULL
                     ORDER BY d.spki
                 ),
                 ARRAY (
                     SELECT DISTINCT public_url FROM mirrors
                     WHERE project_id = $3 AND enabled
                     ORDER BY public_url
                 ),
                 ARRAY (
                     SELECT DISTINCT public_url FROM mirrors
                     WHERE project_id = $3 AND enabled AND required
                     ORDER BY public_url
                 )
             FROM organizations o
             WHERE o.id = $1",
            &[&org, &channel, &project],
        )
        .await?;

    let roots = bundle.pins();
    let file = bundle.verify(&roots).map_err(|_| trust::required())?;
    let scope = Scope {
        organization: row.get(0),
        authority,
        source: snapshot.source,
        policy: snapshot.policy,
        delivery: snapshot.delivery,
        approved_devices: row.get(1),
        public_base_url: c
            .config
            .release
            .as_ref()
            .ok_or_else(release::unavailable)?
            .public_base_url
            .clone(),
        mirror_prefixes: row.get(2),
        required_mirror_prefixes: row.get(3),
        roots,
        minimum_revision: file.revision,
        policy_sha256: bundle.payload_digest().map_err(|_| trust::required())?,
    };

    scope.validate().map_err(|_| {
        release::conflict(
            "SIGNER_NOT_CONFIGURED",
            "请先完成此频道的发布设置和设备授权",
        )
    })?;

    tx.commit().await?;
    Ok(Json(scope))
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct Distribution {
    id: Uuid,
    org_id: Uuid,
    org: String,
    project: String,
    language: String,
    name: String,
    base: Option<String>,
    revision: i64,
    settings: Settings,
    created_at: Option<DateTime<Utc>>,
    updated_at: Option<DateTime<Utc>>,
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct Keyring {
    format: Format,
    key_sha256: String,
    fingerprints: Vec<String>,
    package_fingerprints: Vec<String>,
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct DistributionKeys {
    revision: i64,
    keys: Vec<delivery::Public>,
    keyrings: Vec<Keyring>,
}

#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct SigningKey {
    id: String,
    key_id: String,
    #[schemars(extend("enum"=["ed25519","ml-dsa-87","rsa-4096","openpgp-rsa4096","openpgp-pqc-mldsa87"]))]
    scheme: String,
    #[schemars(extend("enum"=["sparkle_feed","sparkle_archive","apt_repo","rpm_repo","rpm_package"]))]
    usage: String,
    #[schemars(extend("enum"=["active","retired","revoked"]))]
    state: String,
    fingerprint: String,
    created_at: DateTime<Utc>,
    revoked_at: Option<DateTime<Utc>>,
    dependent_packages: Vec<String>,
}

async fn get_all(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(project): Path<Uuid>,
) -> Reply<Distribution> {
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    require(&tx, &s, project, Role::Viewer).await?;
    let row=tx.query_one(
        "SELECT p.organization_id,o.slug,p.slug,p.default_locale,p.name,d.revision,d.settings,d.created_at,d.updated_at
         FROM projects p JOIN organizations o ON p.organization_id=o.id
         LEFT JOIN distribution_settings d ON d.project_id=p.id WHERE p.id=$1",
        &[&project]
    ).await?;
    let data = Distribution {
        id: project,
        org_id: row.try_get(0)?,
        org: row.try_get(1)?,
        project: row.try_get(2)?,
        language: row.try_get(3)?,
        name: row.try_get(4)?,
        base: c.config.release.as_ref().map(|r| r.public_base_url.clone()),
        revision: row.try_get::<_, Option<i64>>(5)?.unwrap_or_default(),
        settings: row
            .try_get::<_, Option<DbJson<Settings>>>(6)?
            .map(|s| s.0)
            .unwrap_or_default(),
        created_at: row.try_get(7)?,
        updated_at: row.try_get(8)?,
    };
    tx.commit().await?;
    Ok(Json(data))
}

async fn keys(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(project): Path<Uuid>,
) -> Reply<DistributionKeys> {
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    require(&tx, &s, project, Role::Viewer).await?;
    let (revision, delivery) = delivery::load(&*tx, project).await?;
    tx.commit().await?;

    let keyrings = [("apt", Format::Apt), ("rpm", Format::Rpm)]
        .into_iter()
        .filter_map(|(name, format)| {
            let key = delivery.key(name).ok()?;
            let (_, bytes) = delivery.keyring(name).ok()?;
            let package_fingerprints = if name == "rpm" {
                vec![
                    delivery
                        .key("rpm-package")
                        .ok()?
                        .fingerprint()
                        .ok()?
                        .to_owned(),
                ]
            } else {
                vec![]
            };
            Some(Keyring {
                format,
                key_sha256: release::sha(bytes),
                fingerprints: vec![key.fingerprint().ok()?.to_owned()],
                package_fingerprints,
            })
        })
        .collect();

    Ok(Json(DistributionKeys {
        revision,
        keys: delivery.keys,
        keyrings,
    }))
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
enum Availability {
    Profile,
    Channel,
    Ready,
}

#[derive(Serialize, JsonSchema)]
pub(super) struct RepositoryDelivery {
    id: Uuid,
    apt: Availability,
    rpm: Availability,
}

async fn repository_delivery(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(project): Path<Uuid>,
) -> Reply<Vec<RepositoryDelivery>> {
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    require(&tx, &s, project, Role::Maintainer).await?;

    let rows = tx
        .query(
            "SELECT c.id,
            CASE WHEN COALESCE(src.profile #> '{descriptor,channels}', '{}') = '{}'
                 OR (src.profile #> '{descriptor,channels}') ? c.slug
            THEN src.profile #> '{descriptor,platforms,linux,packages}' END,
            CASE WHEN policy.enabled THEN policy.settings -> 'repositories' END
         FROM channels c
         LEFT JOIN release_sources src ON src.project_id = c.project_id
         LEFT JOIN channel_policies policy ON policy.channel_id = c.id
         WHERE c.project_id = $1 ORDER BY c.created_at, c.id",
            &[&project],
        )
        .await?;

    let mut result = Vec::with_capacity(rows.len());
    for row in rows {
        let packages = row
            .try_get::<_, Option<DbJson<Vec<String>>>>(1)?
            .map(|item| item.0)
            .unwrap_or_default();
        let destinations = row
            .try_get::<_, Option<DbJson<Vec<String>>>>(2)?
            .map(|item| item.0)
            .unwrap_or_default();
        let status = |package: &str, format: &str| {
            if !packages.iter().any(|item| item == package) {
                Availability::Profile
            } else if destinations.iter().any(|item| item == format) {
                Availability::Ready
            } else {
                Availability::Channel
            }
        };
        result.push(RepositoryDelivery {
            id: row.try_get(0)?,
            apt: status("deb", "apt"),
            rpm: status("rpm", "rpm"),
        });
    }
    tx.commit().await?;
    Ok(Json(result))
}

#[derive(Deserialize)]
struct KeyQuery {
    usage: Option<String>,
    cursor: Option<String>,
}

#[derive(Serialize, JsonSchema)]
pub(super) struct KeyHistory {
    revision: i64,
    #[serde(flatten)]
    page: Page<SigningKey>,
}

async fn key_history(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(project): Path<Uuid>,
    Query(filter): Query<KeyQuery>,
) -> Reply<KeyHistory> {
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    require(&tx, &s, project, Role::Viewer).await?;

    let usage = match filter.usage.as_deref() {
        None => None,
        Some("sparkle_feed") => Some("sparkle"),
        Some("sparkle_archive") => Some("archive"),
        Some("apt_repo") => Some("apt"),
        Some("rpm_repo") => Some("rpm"),
        Some("rpm_package") => Some("rpm-package"),
        _ => return Err(crate::http::ApiError::invalid("usage")),
    };
    let window = Window::<String>::new(filter.cursor.as_deref(), ("keys", project, usage), 50)?;
    let revision = tx
        .query_one(
            "SELECT COALESCE((SELECT revision FROM distribution_settings WHERE project_id=$1),0)",
            &[&project],
        )
        .await?
        .try_get(0)?;
    let rows = tx
        .query(
            include_str!("distribution.sql"),
            &[
                &project,
                &usage,
                &window.time,
                &window.id,
                &window.before,
                &window.take(),
            ],
        )
        .await?;
    let page = window.collect(rows)?;
    tx.commit().await?;

    Ok(Json(KeyHistory { revision, page }))
}

async fn xml(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path((id, digest)): Path<(Uuid, String)>,
) -> release::Result<Response> {
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    require(&tx, &s, id, Role::Viewer).await?;

    let xml: Vec<u8> = tx
        .query_opt(
            "SELECT xml FROM sparkle_publications WHERE project_id = $1 AND digest = $2",
            &[&id, &digest],
        )
        .await?
        .ok_or_else(release::missing)?
        .get(0);

    tx.commit().await?;

    Ok((
        [
            (header::CONTENT_TYPE, "application/xml; charset=utf-8"),
            (
                header::CONTENT_DISPOSITION,
                "attachment; filename=appcast.xml",
            ),
            (
                header::CONTENT_SECURITY_POLICY,
                "sandbox; default-src 'none'",
            ),
        ],
        xml,
    )
        .into_response())
}

#[derive(Serialize, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
pub(super) enum KeyState {
    Retired,
    Revoked,
}

#[derive(Serialize, Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields, tag = "kind", rename_all = "snake_case")]
#[schemars(rename = "DistributionEdit")]
pub(super) enum Edit {
    State {
        revision: i64,
        key: String,
        state: KeyState,
    },
    Settings {
        revision: i64,
        settings: Box<Settings>,
    },
    Key {
        revision: i64,
        key: Enroll,
    },
}

impl Edit {
    async fn level(&self, tx: &Transaction<'_>, project: Uuid) -> release::Result<Level> {
        let Self::Settings { revision, settings } = self else {
            return Ok(Level::Critical);
        };
        let Some(rpm) = &settings.rpm else {
            return Ok(Level::Normal);
        };

        let current = tx
            .query_opt(
                "SELECT revision, settings FROM distribution_settings WHERE project_id = $1",
                &[&project],
            )
            .await?;

        if current.as_ref().map_or(0, |r| r.get::<_, i64>(0)) != *revision {
            return Err(release::conflict(
                "ROW_VERSION_CONFLICT",
                "分发配置已变化，请刷新后重试",
            ));
        }

        let previous = current
            .map(|r| release::decode::<Settings>(r.get(1)))
            .transpose()?
            .and_then(|s| s.rpm);

        if previous.is_none_or(|r| r.require_package_sig) != rpm.require_package_sig {
            return Ok(Level::Sensitive);
        }

        Ok(Level::Normal)
    }
}

async fn change(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(project): Path<Uuid>,
    Json(data): Json<Action<Edit>>,
) -> Reply {
    let action = match &data.edit {
        Edit::State {
            state: KeyState::Retired,
            ..
        } => "distribution.retired",
        Edit::State {
            state: KeyState::Revoked,
            ..
        } => "distribution.revoked",
        Edit::Settings { .. } => "distribution.settings",
        Edit::Key { .. } => "distribution.key",
    };

    let role = if matches!(data.edit, Edit::Settings { .. }) {
        Role::Maintainer
    } else {
        Role::Owner
    };

    let level = {
        let mut db = c.db.get().await?;
        let tx = db.transaction().await?;
        require(&tx, &s, project, role).await?;
        let level = data.edit.level(&tx, project).await?;
        tx.commit().await?;
        level
    };

    let proof = match data.authorize(&c, &s, project, action, role, level).await? {
        Step::Ready(proof) => proof,
        Step::Confirm(options) => return super::actions::confirmation(options, level, &c),
    };

    let public = match &data.edit {
        Edit::Key { key, .. } => Some(key.prepare().await?),
        _ => None,
    };

    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    let (org, _) = proof.consume(&tx, &s).await?;

    if data.edit.level(&tx, project).await? != level {
        return Err(release::conflict(
            "ROW_VERSION_CONFLICT",
            "分发配置已变化，请刷新后重试",
        ));
    }

    let detail = match &data.edit {
        Edit::State {
            revision,
            key,
            state,
        } => {
            delivery::save(&tx, project, *revision, None, None).await?;
            if matches!(state, KeyState::Retired) {
                delivery::allow_retire(&tx, project, key).await?;
            }

            let revoke = matches!(state, KeyState::Revoked);
            let count = tx
                .execute(
                    "UPDATE distribution_keys
                     SET
                         retired_at = CASE WHEN $3 THEN retired_at ELSE clock_timestamp() END,
                         revoked_at = CASE WHEN $3 THEN clock_timestamp() END
                     WHERE project_id = $1
                       AND key_id = $2
                       AND revoked_at IS NULL
                       AND ($3 OR retired_at IS NULL)",
                    &[&project, &key, &revoke],
                )
                .await?;

            if count != 1 {
                return Err(release::conflict(
                    "SIGNING_KEY_STATE_INVALID",
                    "公钥状态已更改",
                ));
            }

            json!({
                "revision": revision + 1,
                "key": key,
                "state": state
            })
        }
        Edit::Settings { settings, revision } => {
            delivery::save(&tx, project, *revision, Some(settings), None).await?;
            json!({"revision": revision + 1})
        }
        Edit::Key { key, revision } => {
            let public = public.as_ref().ok_or_else(delivery::not_ready)?;
            delivery::save(
                &tx,
                project,
                *revision,
                None,
                Some((public, &key.token_digest)),
            )
            .await?;

            json!({
                "usage": key.usage,
                "algorithm": key.algorithm,
                "key": public.key_id,
                "revision": revision + 1
            })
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
        &[&s.identity_id, &org, &action, &project, &detail],
    )
    .await?;

    tx.commit().await?;

    Ok(Json(
        json!({"status": "ready", "revision": detail["revision"]}),
    ))
}
