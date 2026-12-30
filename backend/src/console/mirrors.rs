use super::{App, Reply, actions::Action, content::require};
use crate::{
    access::Role,
    http::ApiError,
    identity::Session,
    mirrors::{self, Settings},
    passkeys::Step,
    storage::Object,
};
use axum::{
    Extension, Json, Router,
    extract::{Path, State},
    routing::{get, post},
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;

pub(super) fn routes() -> Router<App> {
    Router::new()
        .route("/control/projects/{id}/mirrors", get(list).post(change))
        .route("/control/projects/{id}/mirrors/probe", post(probe))
}

async fn list(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(project): Path<Uuid>,
) -> Reply {
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    require(&tx, &s, project, Role::Viewer).await?;

    let data = mirrors::list(&tx, project).await?;

    tx.commit().await?;

    Ok(Json(data))
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "ProbeMirror")]
pub(super) struct Probe {
    url: String,
}

async fn probe(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(project): Path<Uuid>,
    Json(data): Json<Probe>,
) -> Reply {
    {
        let mut db = c.db.get().await?;
        let tx = db.transaction().await?;
        require(&tx, &s, project, Role::Editor).await?;

        tx.commit().await?;
    }

    Ok(Json(json!({"status": mirrors::probe(&data.url).await?})))
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
#[schemars(rename = "MirrorEdit")]
pub(super) enum Edit {
    Save {
        id: Uuid,
        revision: i64,
        settings: Box<Settings>,
    },
    Remove {
        id: Uuid,
        revision: i64,
    },
    Sync {
        id: Uuid,
        revision: i64,
    },
}

async fn change(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(project): Path<Uuid>,
    Json(data): Json<Action<Edit>>,
) -> Reply {
    let action = match data.edit {
        Edit::Save { .. } => "mirror.saved",
        Edit::Remove { .. } => "mirror.deleted",
        Edit::Sync { .. } => "mirror.sync",
    };

    let auth = match data
        .authorize(&c, &s, project, action, Role::Maintainer)
        .await?
    {
        Step::Confirm(options) => {
            return Ok(Json(json!({
                "status": "confirm",
                "options": options,
            })));
        }
        Step::Ready(approval) => approval,
    };

    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    let (org, _) = auth.consume(&tx, &s).await?;
    let mut scheduled = vec![];

    let id = match data.edit {
        Edit::Save {
            id,
            revision,
            settings,
        } => {
            mirrors::save(&tx, project, id, revision, &settings).await?;
            id
        }
        Edit::Remove { id, revision } => {
            mirrors::remove(&tx, project, id, revision).await?;
            id
        }
        Edit::Sync { id, revision } => {
            tx.query_opt(
                "SELECT id
                 FROM mirrors
                 WHERE project_id = $1 AND id = $2 AND revision = $3 AND enabled
                 FOR UPDATE",
                &[&project, &id, &revision],
            )
            .await?
            .ok_or_else(|| ApiError::new(409, "ROW_VERSION_CONFLICT", "镜像已变更或停用"))?;

            for r in tx
                .query(
                    "SELECT * FROM storage_objects o
                     WHERE project_id = $1 AND state = 'ready'
                       AND EXISTS (
                           SELECT FROM object_refs
                           WHERE object_id = o.id AND ref_key LIKE 'mirror:%'
                       )
                     ORDER BY created_at DESC",
                    &[&project],
                )
                .await?
            {
                let job =
                    mirrors::schedule(&tx, &c.config.worker, project, id, &Object::read(&r), true)
                        .await?;
                scheduled.push(job);
            }

            id
        }
    };

    if action != "mirror.sync" {
        tx.execute(
            "UPDATE projects SET settings_revision = settings_revision + 1 WHERE id = $1",
            &[&project],
        )
        .await?;
    }

    tx.execute(
        "INSERT INTO audit_events (actor_id, organization_id, action, target_id, details)
         VALUES ($1, $2, $3, $4, $5)",
        &[
            &s.identity_id,
            &org,
            &action,
            &id,
            &json!({"project": project, "count": scheduled.len()}),
        ],
    )
    .await?;

    tx.commit().await?;

    Ok(Json(json!({
        "status": "ready",
        "id": id,
        "jobs": scheduled,
    })))
}
