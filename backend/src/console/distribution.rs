use super::{App, Reply, actions::Action, content::require};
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
    extract::{Path, State},
    http::header,
    response::{IntoResponse, Response},
    routing::get,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio_postgres::Transaction;
use uuid::Uuid;

pub(super) fn routes() -> Router<App> {
    Router::new()
        .route(
            "/control/projects/{id}/distribution",
            get(get_all).post(change),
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

async fn get_all(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(project): Path<Uuid>,
) -> Reply {
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    require(&tx, &s, project, Role::Viewer).await?;

    let (revision, delivery) = delivery::load(&*tx, project).await?;

    let mut info: Value = tx
        .query_one(include_str!("distribution.sql"), &[&project])
        .await?
        .get(0);

    tx.commit().await?;

    let keyrings: Vec<_> = ["apt", "rpm"]
        .into_iter()
        .filter_map(|format| {
            let key = delivery.key(format).ok()?;
            let (_, bytes) = delivery.keyring(format).ok()?;

            let packages = if format == "rpm" {
                vec![delivery.key("rpm-package").ok()?.fingerprint().ok()?]
            } else {
                vec![]
            };

            Some(json!({
                "format": format,
                "keySha256": release::sha(bytes),
                "fingerprints": [key.fingerprint().ok()?],
                "packageFingerprints": packages
            }))
        })
        .collect();

    info["revision"] = json!(revision);
    info["settings"] = json!(delivery.settings);
    info["keys"] = json!(delivery.keys);
    info["base"] = json!(c.config.release.as_ref().map(|r| &r.public_base_url));
    info["keyrings"] = json!(keyrings);

    Ok(Json(info))
}

async fn records(
    c: App,
    s: Session,
    project: Uuid,
    channel: Option<Uuid>,
    statement: &str,
) -> Reply {
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    require(&tx, &s, project, Role::Viewer).await?;

    let rows = tx.query(statement, &[&project, &channel]).await?;
    tx.commit().await?;

    let items: Vec<Value> = rows.iter().map(|row| row.get(0)).collect();
    Ok(Json(json!({"items": items})))
}

async fn packages(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(id): Path<Uuid>,
) -> Reply {
    records(c, s, id, None, include_str!("packages.sql")).await
}

async fn memberships(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path((id, channel)): Path<(Uuid, Uuid)>,
) -> Reply {
    records(c, s, id, Some(channel), include_str!("packages.sql")).await
}

async fn publications(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(id): Path<Uuid>,
) -> Reply {
    records(c, s, id, None, include_str!("repositories.sql")).await
}

async fn pointers(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path((id, channel)): Path<(Uuid, Uuid)>,
) -> Reply {
    records(c, s, id, Some(channel), include_str!("repositories.sql")).await
}

async fn feeds(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(id): Path<Uuid>,
) -> Reply {
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    require(&tx, &s, id, Role::Viewer).await?;

    let items: Vec<Value> = tx
        .query(include_str!("sparkle.sql"), &[&id])
        .await?
        .iter()
        .map(|r| r.get(0))
        .collect();

    tx.commit().await?;
    Ok(Json(json!({"items": items})))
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
