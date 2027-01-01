use crate::{
    access,
    console::tests::{body, console, cookie, login, request},
};
use serde_json::{Value, json};
use uuid::Uuid;

#[tokio::test]
#[ignore = "requires APIV3_TEST_DATABASE_URL"]
async fn project_creation_revision_permissions_and_channel_dependencies() {
    let (app, db) = console(true).await;
    let token = cookie(&login(&app).await);
    let org = access::bootstrap_owner(&db, 71, "sample", "Sample")
        .await
        .unwrap();
    let create = format!("/control/organizations/{org}/projects");
    let project = json!({"slug":"launcher","name":"Launcher","default_locale":"zh_CN","locales":["zh-cn","en_us"],
        "channels":[{"name":"Release","slug":"stable"},{"name":"Beta","slug":"beta"}]});
    let mut malformed = project.clone();
    malformed["channels"][1]["slug"] = json!("!bad");
    request(&app, &create, &token, Some(&malformed.to_string()), 400).await;
    let id =
        body(request(&app, &create, &token, Some(&project.to_string()), 200).await).await["id"]
            .as_str()
            .unwrap()
            .to_owned();
    request(&app, &create, &token, Some(&project.to_string()), 409).await;
    let path = format!("/control/projects/{id}/settings");
    let summary = body(
        request(
            &app,
            &format!("/control/projects/{id}/summary"),
            &token,
            None,
            200,
        )
        .await,
    )
    .await;
    assert_eq!(summary["supportedLocales"], json!(["zh-CN", "en-US"]));

    let data = body(
        request(
            &app,
            &format!("/control/projects/{id}/channels"),
            &token,
            None,
            200,
        )
        .await,
    )
    .await;
    let channels = data.as_array().unwrap();
    assert_eq!(channels[0]["slug"], "stable");
    assert_eq!(channels[1]["slug"], "beta");

    let stable = &channels[0]["id"];
    let beta = &channels[1]["id"];

    let post = async |revision: i64, edit: Value, status: u16| {
        let data = json!({"revision":revision,"edit":edit}).to_string();
        body(request(&app, &path, &token, Some(&data), status).await).await
    };
    let bad = post(
        1,
        json!({"kind":"locales","locales":["en_US","en-us"],"default_locale":"en-US"}),
        400,
    )
    .await;
    assert_eq!(bad["code"], "INVALID_LOCALE_CONFIG");
    let conn = db.get().await.unwrap();
    let project = Uuid::parse_str(&id).unwrap();
    let announcement:Uuid=conn.query_one("INSERT INTO announcements(project_id,scope_channels) VALUES($1,'{stable}') RETURNING id",&[&project]).await.unwrap().get(0);
    conn.execute("INSERT INTO announcement_translations(announcement_id,locale,title,body_markdown) VALUES($1,'zh-CN','Title','Body')",&[&announcement]).await.unwrap();
    let denied = post(
        1,
        json!({"kind":"locales","default_locale":"en-US","locales":["en-US"]}),
        409,
    )
    .await;
    assert_eq!(denied["code"], "LOCALE_IN_USE");
    let denied = post(1, json!({"kind":"delete_channel","id":stable}), 409).await;
    assert_eq!(denied["code"], "CHANNEL_HAS_ANNOUNCEMENTS");
    post(
        1,
        json!({"kind":"rename_channel","name":"Testing","id":beta}),
        200,
    )
    .await;
    let stale = post(1, json!({"kind":"general","name":"Stale"}), 409).await;
    assert_eq!(stale["code"], "ROW_VERSION_CONFLICT");
    post(2, json!({"kind":"delete_channel","id":beta}), 200).await;
    conn.execute("DELETE FROM announcements WHERE id=$1", &[&announcement])
        .await
        .unwrap();
    let last = post(3, json!({"kind":"delete_channel","id":stable}), 409).await;
    assert_eq!(last["code"], "LAST_CHANNEL");
    post(
        3,
        json!({"kind":"add_channel","name":"Nightly","slug":"nightly"}),
        200,
    )
    .await;
    conn.execute(
        "UPDATE memberships SET role='editor' WHERE organization_id=$1",
        &[&org],
    )
    .await
    .unwrap();
    post(
        4,
        json!({"kind":"locales","default_locale":"en-US","locales":["en-US"]}),
        403,
    )
    .await;
    let a = post(4, json!({"kind":"general","name":"One"}), 200).await;
    let b = post(5, json!({"kind":"general","name":"Two"}), 200).await;
    assert_eq!(a["revision"], 5);
    assert_eq!(b["revision"], 6);
}

#[tokio::test]
#[ignore = "requires APIV3_TEST_DATABASE_URL"]
async fn target_constraints_revision_races_and_audit_are_transactional() {
    let (app, db) = console(true).await;
    let token = cookie(&login(&app).await);
    let org = access::bootstrap_owner(&db, 71, "sample", "Sample")
        .await
        .unwrap();
    let create = format!("/control/organizations/{org}/projects");
    let res = body(
        request(
            &app,
            &create,
            &token,
            Some(r#"{"slug":"app","name":"Application"}"#),
            200,
        )
        .await,
    )
    .await;
    let path = format!("/control/projects/{}/settings", res["id"].as_str().unwrap());
    let post = async |revision: i64, edit: Value, status: u16| {
        let data = json!({"revision":revision,"edit":edit}).to_string();
        body(request(&app, &path, &token, Some(&data), status).await).await
    };
    let target = json!({"kind":"add_target","platform":"linux","arch":"arm64","package_format":"deb","delivery":"package_repo"});
    for (field, value) in [
        ("platform", "macos"),
        ("arch", "universal"),
        ("delivery", "direct"),
        ("package_format", "tar-gz"),
    ] {
        let mut invalid = target.clone();
        invalid[field] = json!(value);
        post(1, invalid, 400).await;
    }
    let saved = post(1, target.clone(), 200).await;
    let duplicate = post(2, target, 409).await;
    assert_eq!(duplicate["code"], "TARGET_EXISTS");
    let renamed = json!({"kind":"rename_target","id":saved["id"],"label":"Debian ARM64"});
    post(2, renamed, 200).await;
    let data = body(
        request(
            &app,
            &path.replace("/settings", "/targets"),
            &token,
            None,
            200,
        )
        .await,
    )
    .await;
    assert_eq!(data["targets"][0]["label"], "Debian ARM64");
    post(3, json!({"kind":"delete_target","id":saved["id"]}), 200).await;
    let edit = async |name: &str| {
        use axum::{
            body::Body,
            http::{Request, header},
        };
        use tower::ServiceExt;
        let req = Request::post(&path)
            .header(header::COOKIE, &token)
            .header(header::ORIGIN, "http://localhost:3400")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({"revision":4,"edit":{"kind":"general","name":name}}).to_string(),
            ))
            .unwrap();
        app.clone().oneshot(req).await.unwrap().status().as_u16()
    };
    let (a, b) = tokio::join!(edit("First"), edit("Second"));
    assert!(matches!((a, b), (200, 409) | (409, 200)));
    let count:i64=db.get().await.unwrap().query_one("SELECT count(*) FROM audit_events WHERE organization_id=$1 AND action LIKE 'project.%'",&[&org]).await.unwrap().get(0);
    assert_eq!(count, 5);
}
