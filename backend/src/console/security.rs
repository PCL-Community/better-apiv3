use super::{App, Reply};
use crate::{
    access::{self, Role},
    http::ApiError,
    identity::{Session, lock_session, revoke_others},
    passkeys::sudo::{self, SudoStatus},
};
use axum::{
    Extension, Json, Router,
    extract::{Path, State},
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;
use webauthn_rs::prelude::{PublicKeyCredential, RegisterPublicKeyCredential};

pub(super) fn routes() -> Router<App> {
    Router::new()
        .route("/control/security", get(summary))
        .route("/control/organizations/{id}/sudo", get(sudo_status))
        .route("/control/organizations/{id}/sudo/end", post(end_sudo))
        .route("/control/security/register", post(register))
        .route("/control/security/finish", post(finish))
        .route("/control/security/remove", post(remove))
        .route("/control/security/revoke", post(revoke))
}

#[derive(Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
struct SessionInfo {
    id: Uuid,
    current: bool,
    user_agent: Option<String>,
    updated_at: DateTime<Utc>,
    created_at: DateTime<Utc>,
    expires_at: DateTime<Utc>,
}

#[derive(Serialize, schemars::JsonSchema)]
pub(super) struct Security {
    #[serde(flatten)]
    profile: crate::passkeys::Summary,
    sessions: Vec<SessionInfo>,
}

async fn summary(State(c): State<App>, Extension(s): Extension<Session>) -> Reply<Security> {
    let profile = c.passkeys.summary(&c.db, &s).await?;

    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    lock_session(&tx, &s).await?;

    let rows = tx
        .query(
            "SELECT id, created_at, expires_at, user_agent, refreshed_at
             FROM sessions
             WHERE identity_id = $1
               AND expires_at > now()
               AND created_at > now() - interval '12 hours'
             ORDER BY created_at DESC",
            &[&s.identity_id],
        )
        .await?;
    let mut sessions = vec![];

    for row in rows {
        let id: Uuid = row.try_get(0)?;

        sessions.push(SessionInfo {
            id,
            current: s.id == id,
            user_agent: row.try_get(3)?,
            updated_at: row.try_get(4)?,
            created_at: row.try_get(1)?,
            expires_at: row.try_get(2)?,
        });
    }

    tx.commit().await?;

    Ok(Json(Security { profile, sessions }))
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "RegisterPasskey")]
pub(super) struct Registration {
    label: String,
    code: Option<String>,
    #[schemars(with = "Option<serde_json::Value>")]
    proof: Option<PublicKeyCredential>,
}

async fn register(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Json(d): Json<Registration>,
) -> Reply {
    Ok(Json(json!(
        c.passkeys
            .start_registration(&c.db, &s, &d.label, d.code.as_deref(), d.proof.as_ref())
            .await?
    )))
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "FinishRegistration")]
pub(super) struct Complete {
    label: String,
    #[schemars(with = "serde_json::Value")]
    response: RegisterPublicKeyCredential,
}

async fn finish(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Json(d): Json<Complete>,
) -> Reply {
    let id = c
        .passkeys
        .finish_registration(&c.db, &s, &d.label, &d.response)
        .await?;
    Ok(Json(json!({"id": id})))
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "RemovePasskey")]
pub(super) struct Remove {
    id: Uuid,
    #[schemars(with = "Option<serde_json::Value>")]
    proof: Option<PublicKeyCredential>,
}

async fn remove(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Json(d): Json<Remove>,
) -> Reply {
    Ok(Json(json!(
        c.passkeys.remove(&c.db, &s, d.id, d.proof.as_ref()).await?
    )))
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "RevokeSession")]
pub(super) struct Revoke {
    id: Option<Uuid>,
}

async fn revoke(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Json(d): Json<Revoke>,
) -> Reply {
    if d.id == Some(s.id) {
        return Err(ApiError::invalid("id"));
    }

    Ok(Json(json!({
        "count": revoke_others(&c.db, &s, d.id).await?,
    })))
}

async fn sudo_status(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(org): Path<Uuid>,
) -> Reply<SudoStatus> {
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    let current = access::require(&tx, &s, org, Role::Viewer).await?;
    let status = sudo::status(&tx, &s, org, &current, c.options.sudo_timeout_minutes).await?;
    tx.commit().await?;

    Ok(Json(status))
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct EndSudo {}

async fn end_sudo(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(org): Path<Uuid>,
    Json(_): Json<EndSudo>,
) -> Reply<SudoStatus> {
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    lock_session(&tx, &s).await?;
    sudo::end(&tx, &s, org).await?;
    tx.commit().await?;

    Ok(Json(SudoStatus {
        remaining_seconds: 0,
        timeout_minutes: c.options.sudo_timeout_minutes,
    }))
}
