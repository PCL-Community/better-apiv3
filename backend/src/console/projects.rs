use super::{App, Reply};
use crate::{
    access::{self, Role, Target},
    http::ApiError,
    identity::Session,
    passkeys::{Command, Step},
};
use axum::{
    Extension, Json, Router,
    extract::{Path, State},
    routing::get,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;
use webauthn_rs::prelude::PublicKeyCredential;

pub(super) fn routes() -> Router<App> {
    Router::new()
        .route("/control/organizations/{id}", get(organization))
        .route(
            "/control/organizations/{id}/access",
            get(members).post(change_access),
        )
        .route("/control/organizations/{id}/audit", get(audit))
        .route("/control/projects/{id}", get(project))
}

async fn organization(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(id): Path<Uuid>,
) -> Reply {
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    let access = access::require(&tx, &s, id, Role::Viewer).await?;

    let row = tx
        .query_one("SELECT name, slug FROM organizations WHERE id = $1", &[&id])
        .await?;

    let projects = tx
        .query(
            "SELECT jsonb_build_object(
                 'id', id,
                 'organizationId', organization_id,
                 'name', name,
                 'slug', slug,
                 'visibility', visibility,
                 'defaultLocale', default_locale,
                 'supportedLocales', locales,
                 'features', features,
                 'createdAt', created_at,
                 'updatedAt', updated_at
             )
             FROM projects
             WHERE organization_id = $1
             ORDER BY name, id",
            &[&id],
        )
        .await?;

    let projects = projects
        .iter()
        .map(|p| p.get::<_, Value>(0))
        .collect::<Vec<_>>();

    tx.commit().await?;

    Ok(Json(json!({
        "id": id,
        "name": row.try_get::<_, &str>(0)?,
        "slug": row.try_get::<_, &str>(1)?,
        "role": access.role,
        "policy_version": access.policy_version,
        "projects": projects,
    })))
}

async fn project(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(id): Path<Uuid>,
) -> Reply {
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    let missing = || ApiError::new(404, "PROJECT_NOT_FOUND", "项目不存在");
    let org: Uuid = tx
        .query_opt("SELECT organization_id FROM projects WHERE id = $1", &[&id])
        .await?
        .ok_or_else(missing)?
        .try_get(0)?;
    let a = access::require(&tx, &s, org, Role::Viewer).await?;

    let row = tx
        .query_opt(
            include_str!("overview.sql"),
            &[&id, &org, &(a.role >= Role::Maintainer)],
        )
        .await?
        .ok_or_else(missing)?;
    let mut data: Value = row.try_get(0)?;
    data["role"] = json!(a.role);

    tx.commit().await?;

    Ok(Json(data))
}

#[derive(Serialize, schemars::JsonSchema)]
pub(super) struct Memberships {
    members: Vec<access::Member>,
    rules: Option<Vec<access::Rule>>,
    policy_version: i64,
}

async fn members(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(id): Path<Uuid>,
) -> Reply<Memberships> {
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    let role = access::require(&tx, &s, id, Role::Viewer).await?;

    let members = access::members(&tx, &s, id).await?;
    let rules = if role.role == Role::Owner {
        Some(access::rules(&tx, &s, id).await?)
    } else {
        None
    };

    tx.commit().await?;

    Ok(Json(Memberships {
        members,
        rules,
        policy_version: role.policy_version,
    }))
}

#[derive(Serialize, Deserialize, schemars::JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
#[schemars(rename = "AccessEdit")]
enum Edit {
    AddMember {
        github_id: i64,
        role: Role,
    },
    SetMember {
        identity: Uuid,
        role: Option<Role>,
        disabled: bool,
    },
    AddRule {
        target: Target,
        role: Role,
    },
    DeleteRule {
        id: Uuid,
    },
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "ChangeAccess")]
pub(super) struct Change {
    edit: Edit,
    policy_version: i64,
    #[schemars(with = "Option<serde_json::Value>")]
    proof: Option<PublicKeyCredential>,
}

async fn change_access(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(id): Path<Uuid>,
    Json(d): Json<Change>,
) -> Reply {
    let payload = serde_json::to_vec(&d.edit).map_err(|_| ApiError::invalid("edit"))?;
    let expected = d.policy_version.to_string();

    let command = Command {
        organization: id,
        action: "organization.access",
        target: id,
        payload: &payload,
        if_match: Some(&expected),
    };

    let approval = match c
        .passkeys
        .authorize(&c.db, &s, &command, d.proof.as_ref())
        .await?
    {
        Step::Confirm(options) => {
            return Ok(Json(json!({
                "status": "confirm",
                "options": options,
                "change": d.edit,
            })));
        }
        Step::Ready(approval) => approval,
    };

    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    let manager = approval.consume(&tx, &s, &command).await?;

    if manager.access.policy_version != d.policy_version {
        return Err(ApiError::new(
            409,
            "POLICY_CHANGED",
            "组织权限已变更，请刷新后重试",
        ));
    }

    let target = match d.edit {
        Edit::AddMember { github_id, role } => manager.add_member(github_id, role).await?,
        Edit::SetMember {
            identity,
            role,
            disabled,
        } => {
            manager.set_member(identity, role, disabled).await?;
            identity
        }
        Edit::AddRule { target, role } => manager.create_rule(target, role).await?,
        Edit::DeleteRule { id } => {
            manager.delete_rule(id).await?;
            id
        }
    };

    tx.commit().await?;

    Ok(Json(json!({"status": "ready", "id": target})))
}

async fn audit(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(id): Path<Uuid>,
    axum::extract::Query(query): axum::extract::Query<access::AuditQuery>,
) -> Reply<access::AuditPage> {
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    let page = access::list_audit(&tx, &s, id, &query).await?;

    tx.commit().await?;

    Ok(Json(page))
}
