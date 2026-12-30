use super::{App, Reply};
use crate::{access, http::ApiError, identity::Session};
use axum::{
    Extension, Json, Router,
    extract::{Path, State},
    routing::post,
};
use serde::Deserialize;
use serde_json::json;
use uuid::Uuid;

pub(super) fn routes() -> Router<App> {
    Router::new().route("/control/organizations/{id}/name", post(rename))
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "RenameOrganization")]
pub(super) struct Rename {
    name: String,
    previous_name: String,
    policy_version: i64,
}

async fn rename(
    State(control): State<App>,
    Extension(session): Extension<Session>,
    Path(org): Path<Uuid>,
    Json(input): Json<Rename>,
) -> Reply {
    let name = input.name.trim();

    if !(1..=100).contains(&name.encode_utf16().count()) || name.contains('\0') {
        return Err(ApiError::invalid("name"));
    }

    let mut db = control.db.get().await?;
    let tx = db.transaction().await?;
    access::manage(&tx, &session, org, input.policy_version).await?;

    let changed = tx
        .execute(
            "UPDATE organizations SET name = $2 WHERE id = $1 AND name = $3",
            &[&org, &name, &input.previous_name],
        )
        .await?;

    if changed != 1 {
        return Err(ApiError::new(
            409,
            "ROW_VERSION_CONFLICT",
            "组织名称已变更，请刷新后重试",
        ));
    }

    if input.previous_name != name {
        tx.execute(
            "INSERT INTO audit_events (actor_id, organization_id, action, target_id, details)
             VALUES ($1, $2, 'organization.updated', $2, $3)",
            &[
                &session.identity_id,
                &org,
                &json!({"name": name, "previousName": input.previous_name}),
            ],
        )
        .await?;
    }

    tx.commit().await?;

    Ok(Json(json!({"id": org, "name": name})))
}

#[cfg(test)]
mod tests {
    use crate::{
        access,
        console::tests::{body, console, cookie, login, request},
    };
    use serde_json::json;

    #[tokio::test]
    #[ignore = "requires APIV3_TEST_DATABASE_URL"]
    async fn rename_is_owner_only_and_preserves_the_public_slug() {
        let (app, db) = console(true).await;
        let token = cookie(&login(&app).await);
        let org = access::bootstrap_owner(&db, 71, "lab", "Lab")
            .await
            .unwrap();
        let page = format!("/control/organizations/{org}");
        let path = format!("{page}/name");
        let before = body(request(&app, &page, &token, None, 200).await).await;
        let version = before["policy_version"].as_i64().unwrap();

        let change = async |name: &str, policy: i64, status: u16| {
            let input = json!({
                "policy_version": policy,
                "previous_name": "Lab",
                "name": name,
            })
            .to_string();

            body(request(&app, &path, &token, Some(&input), status).await).await
        };

        change("  ", version, 400).await;
        change(&"🦀".repeat(51), version, 400).await;
        assert_eq!(
            change("New", version - 1, 409).await["code"],
            "POLICY_CHANGED"
        );

        assert_eq!(
            change("  开源项目  ", version, 200).await["name"],
            "开源项目"
        );

        assert_eq!(
            change("New", version, 409).await["code"],
            "ROW_VERSION_CONFLICT"
        );
        let after = body(request(&app, &page, &token, None, 200).await).await;
        assert_eq!(after["name"], "开源项目");
        assert_eq!(after["slug"], "lab");
        assert_eq!(after["policy_version"], version);

        let account = body(request(&app, "/control/me", &token, None, 200).await).await;
        assert_eq!(account["organizations"][0]["name"], "开源项目");

        let conn = db.get().await.unwrap();

        conn.execute(
            "UPDATE memberships SET role = 'maintainer' WHERE organization_id = $1",
            &[&org],
        )
        .await
        .unwrap();

        change("Other", version, 403).await;

        let event = conn
            .query_one(
                "SELECT details
                 FROM audit_events
                 WHERE organization_id = $1
                   AND target_id = $1
                   AND action = 'organization.updated'",
                &[&org],
            )
            .await
            .unwrap();

        assert_eq!(
            event.get::<_, serde_json::Value>(0),
            json!({"name": "开源项目", "previousName": "Lab"})
        );
    }
}
