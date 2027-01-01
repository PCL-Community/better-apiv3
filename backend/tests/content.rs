mod common;

use axum::{
    Router,
    body::{Body, to_bytes},
    http::{HeaderMap, Request},
};
use deadpool_postgres::Client;
use serde_json::{Value, json};
use std::time::Duration;
use tower::ServiceExt;

async fn fixture() -> (Router, Client) {
    let (app, db) = common::setup().await;
    let client = db.get().await.unwrap();

    client
        .batch_execute(
            "INSERT INTO organizations (slug) VALUES ('acme');
             INSERT INTO projects (organization_id, slug, default_locale, locales)
             SELECT id, 'client', 'en-US', '{zh-CN,zh-TW,en-US,de,pt-BR}'
             FROM organizations;",
        )
        .await
        .unwrap();

    (app, client)
}

async fn send(app: &Router, request: Request<Body>, expected: u16) -> (HeaderMap, Value) {
    let (parts, body) = app.clone().oneshot(request).await.unwrap().into_parts();
    let bytes = to_bytes(body, 2 * 1024 * 1024).await.unwrap();

    assert_eq!(
        parts.status.as_u16(),
        expected,
        "{}",
        String::from_utf8_lossy(&bytes)
    );

    if expected == 304 {
        assert!(bytes.is_empty());
        return (parts.headers, Value::Null);
    }

    let body: Value = serde_json::from_slice(&bytes).unwrap();

    if expected >= 400 {
        assert_eq!(parts.headers["cache-control"], "no-store");
        assert_eq!(
            parts.headers["x-request-id"].to_str().unwrap(),
            body["requestId"]
        );
    }

    (parts.headers, body)
}

async fn get(app: &Router, path: &str, etag: Option<&str>, expected: u16) -> (HeaderMap, Value) {
    let mut req = Request::get(format!("/v3/acme/client/{path}"));
    if let Some(tag) = etag {
        req = req.header("if-none-match", tag);
    }
    send(app, req.body(Body::empty()).unwrap(), expected).await
}

#[tokio::test]
#[ignore = "requires APIV3_TEST_DATABASE_URL"]
async fn paginate_only_visible_and_reviewed_announcements_across_pinned_and_date_ties() {
    let (app, db) = fixture().await;

    db.batch_execute(
        r#"
            INSERT INTO announcements (id, project_id, state, pinned, published_at)
            SELECT ('00000000-0000-4000-8000-00000000000' || n)::uuid, id,
                   CASE
                       WHEN n = 8 THEN 'archived'
                       WHEN n = 9 THEN 'draft'
                       ELSE 'published'
                   END,
                   n = 1,
                   CASE
                       WHEN n = 1 THEN '2020-01-01T00:00:00Z'
                       ELSE '2021-05-02T03:04:05.789Z'
                   END::timestamptz
            FROM projects
            CROSS JOIN generate_series(1, 9) n;

            UPDATE announcements SET scope_packages = '{rpm}' WHERE right(id::text, 1) = '4';

            UPDATE announcements
            SET scope_platforms = '{windows}'
            WHERE right(id::text, 1) = '5';

            UPDATE announcements SET scope_channels = '{beta}' WHERE right(id::text, 1) = '6';

            INSERT INTO announcement_translations (
                announcement_id, locale, title, body_markdown, reviewed_at
            )
            SELECT id, 'en-US', right(id::text, 1), 'Text',
                   CASE WHEN right(id::text, 1) <> '7' THEN now() END
            FROM announcements;

            INSERT INTO announcement_translations (
                announcement_id, locale, title, body_markdown, actions, reviewed_at
            )
            SELECT id, 'zh-TW', '置頂', '內容', '[{"label":"詳情","url":"https://example.com/"}]',
                   now()
            FROM announcements
            WHERE pinned;

            INSERT INTO announcement_translations (
                announcement_id, locale, title, body_markdown
            )
            SELECT id, 'zh-CN', '未审核', '内容'
            FROM announcements
            WHERE pinned;
        "#,
    )
    .await
    .unwrap();

    let path = "announcements?package=deb&platform=linux&channel=stable&limit=1&locale=zh_Hant_HK";
    let (headers, page) = get(&app, path, None, 200).await;
    assert_eq!(page["requestedLocale"], "zh-Hant-HK");

    assert_eq!(
        page["items"],
        json!([{
            "id": "00000000-0000-4000-8000-000000000001",
            "title": "置頂",
            "bodyMarkdown": "內容",
            "actions": [{"label": "詳情", "url": "https://example.com/"}],
            "locale": "zh-TW",
            "fallbackUsed": true,
            "availableLocales": ["zh-TW", "en-US"],
            "publishedAt": "2020-01-01T00:00:00.000Z",
            "pinned": true,
        }])
    );

    let etag = headers["etag"].to_str().unwrap();
    let (revalidated, _) = get(&app, path, Some(&format!("W/{etag}")), 304).await;

    assert!(
        revalidated
            .get_all("vary")
            .iter()
            .any(|v| v == "Accept-Language")
    );

    let next = |page: &Value| format!("{path}&cursor={}", page["nextCursor"].as_str().unwrap());
    let (_, page) = get(&app, &next(&page), None, 200).await;
    assert_eq!(page["items"][0]["title"], "3");

    let (_, page) = get(&app, &next(&page), None, 200).await;
    assert_eq!(page["items"][0]["title"], "2");
    assert_eq!(page["nextCursor"], Value::Null);

    let (_, all) = get(&app, "announcements", None, 200).await;
    assert_eq!(all["items"].as_array().unwrap().len(), 6);

    for query in [
        "limit=51",
        "platform=other",
        "package=-deb",
        "channel=Beta",
        "cursor=oops",
    ] {
        let (_, body) = get(&app, &format!("announcements?{query}"), None, 400).await;

        assert_eq!(
            body["code"],
            if query.starts_with("cursor") {
                "INVALID_CURSOR"
            } else {
                "VALIDATION_ERROR"
            }
        );
    }

    db.batch_execute("UPDATE announcement_translations SET title = '公告' WHERE locale = 'zh-TW'")
        .await
        .unwrap();
    let (_, page) = get(&app, path, Some(etag), 200).await;
    assert_eq!(page["items"][0]["title"], "公告");
    db.batch_execute("UPDATE projects SET visibility = 'private'")
        .await
        .unwrap();

    assert_eq!(
        get(&app, path, Some(etag), 404).await.1["code"],
        "PROJECT_NOT_FOUND"
    );
}

#[tokio::test]
#[ignore = "requires APIV3_TEST_DATABASE_URL"]
async fn scheduled_visibility_invalidates_cached_detail_and_empty_list_without_a_write() {
    let (app, db) = fixture().await;

    db.batch_execute(
        "INSERT INTO announcements (project_id, state, published_at, starts_at, ends_at)
         SELECT id, 'published', now(), now() + interval '500 milliseconds',
                now() + interval '1600 milliseconds'
         FROM projects;

         INSERT INTO announcement_translations (
             announcement_id, locale, title, body_markdown, reviewed_at
         )
         SELECT id, 'en-US', 'Scheduled', 'Text', now()
         FROM announcements;",
    )
    .await
    .unwrap();

    let (headers, first) = get(&app, "announcements", None, 200).await;
    assert_eq!(first["items"], json!([]));
    assert_eq!(
        headers["cache-control"],
        "public, max-age=0, must-revalidate"
    );
    tokio::time::sleep(Duration::from_millis(650)).await;

    let (active, page) = get(
        &app,
        "announcements",
        Some(headers["etag"].to_str().unwrap()),
        200,
    )
    .await;
    let detail = format!("announcements/{}", page["items"][0]["id"].as_str().unwrap());
    let (detail_headers, item) = get(&app, &detail, None, 200).await;
    assert_eq!(item["requestedLocale"], "en-US");
    assert_eq!(detail_headers["content-language"], "en-US");

    tokio::time::sleep(Duration::from_millis(1050)).await;

    let (_, hidden) = get(
        &app,
        "announcements",
        Some(active["etag"].to_str().unwrap()),
        200,
    )
    .await;

    assert_eq!(hidden["items"], json!([]));

    get(
        &app,
        &detail,
        Some(detail_headers["etag"].to_str().unwrap()),
        404,
    )
    .await;
}

#[tokio::test]
#[ignore = "requires APIV3_TEST_DATABASE_URL"]
async fn release_notes_follow_activation_locale_changes_and_github_publication() {
    let (app, db) = fixture().await;

    db.batch_execute(
        "INSERT INTO release_descriptions (id, project_id, version, version_code)
         SELECT '00000000-0000-4000-8000-000000000001', id,
                '2.15.1-nightly.b00badc0ffee', 524
         FROM projects;

         INSERT INTO release_notes (release_id, locale, markdown)
         SELECT id, tag, body
         FROM release_descriptions
         CROSS JOIN (VALUES
             ('en-US', '<summary>Summary &amp; details</summary>'),
             ('zh-TW', '簡介'),
             ('pt-BR', '  '),
             ('es', 'Unavailable')
         ) AS n(tag, body);",
    )
    .await
    .unwrap();

    let path = "releases/00000000-0000-4000-8000-000000000001/notes";
    assert_eq!(
        get(&app, path, None, 404).await.1["code"],
        "RELEASE_NOT_PUBLIC"
    );

    db.batch_execute("UPDATE release_descriptions SET published_at = now()")
        .await
        .unwrap();
    let url = format!("{path}?locale=pt_br");
    let (headers, notes) = get(&app, &url, None, 200).await;

    assert_eq!(
        notes,
        json!({
            "releaseId": "00000000-0000-4000-8000-000000000001",
            "version": "2.15.1-nightly.b00badc0ffee",
            "versionCode": 524,
            "requestedLocale": "pt-BR",
            "locale": "en-US",
            "fallbackUsed": true,
            "availableLocales": ["zh-TW", "en-US"],
            "notesMarkdown": "<summary>Summary &amp; details</summary>",
            "githubPublished": false,
        })
    );

    let tag = headers["etag"].to_str().unwrap();
    let (revalidated, _) = get(&app, &url, Some(tag), 304).await;
    assert_eq!(revalidated["content-language"], "en-US");

    db.batch_execute(
        "UPDATE release_descriptions SET github_published_at = now();
         UPDATE projects SET default_locale = 'zh-TW'",
    )
    .await
    .unwrap();

    let (_, updated) = get(&app, &url, Some(tag), 200).await;
    assert_eq!(updated["notesMarkdown"], "簡介");
    assert_eq!(updated["githubPublished"], true);

    db.batch_execute("DELETE FROM release_notes").await.unwrap();
    let (_, empty) = get(&app, &url, None, 200).await;
    assert_eq!(empty["locale"], "pt-BR");
    assert_eq!(empty["notesMarkdown"], "");
    assert_eq!(empty["fallbackUsed"], false);
    db.batch_execute("UPDATE release_descriptions SET published_at = NULL")
        .await
        .unwrap();

    assert_eq!(
        get(&app, &url, Some(tag), 404).await.1["code"],
        "RELEASE_NOT_PUBLIC"
    );
}

async fn lobby(app: &Router, db: &Client) {
    let (_, empty) = get(app, "lobby/status", None, 200).await;
    assert_eq!(empty["degradedReason"], "no_services");

    db.batch_execute(
        "INSERT INTO lobby_services (project_id, slug, name, critical, created_at)
         SELECT id, 'auth', 'Authentication', true, now() - interval '5 minutes'
         FROM projects;

         INSERT INTO lobby_services (project_id, slug, name)
         SELECT id, 'chat', 'Chat'
         FROM projects;

         INSERT INTO lobby_credentials (service_id, token_digest, token_prefix)
         SELECT id, sha256(convert_to('sample-' || slug, 'UTF8')), 'sample'
         FROM lobby_services;",
    )
    .await
    .unwrap();
}

fn heartbeat(service: &str, token: &str, body: impl Into<Body>) -> Request<Body> {
    Request::post(format!(
        "/v3/acme/client/lobby/services/{service}/heartbeat"
    ))
    .header("content-type", "application/json")
    .header("authorization", format!("Bearer {token}"))
    .body(body.into())
    .unwrap()
}

#[tokio::test]
#[ignore = "requires APIV3_TEST_DATABASE_URL"]
async fn heartbeat_receipts_revocation_and_per_credential_limit_are_atomic() {
    let (app, db) = fixture().await;
    lobby(&app, &db).await;
    let payload = r#"{"status":"operational"}"#;
    send(&app, heartbeat("auth", "sample-chat", payload), 401).await;

    send(
        &app,
        heartbeat("auth", "sample-auth", " ".repeat(8193)),
        413,
    )
    .await;

    send(
        &app,
        heartbeat("auth", "sample-auth", r#"{"status":"unknown"}"#),
        400,
    )
    .await;

    let report = || heartbeat("auth", "sample-auth", payload);
    let (a, b) = tokio::join!(app.clone().oneshot(report()), app.clone().oneshot(report()));
    let mut results = [a.unwrap(), b.unwrap()];
    results.sort_unstable_by_key(|res| res.status());
    assert_eq!(results[0].status(), 200);
    assert_eq!(results[0].headers()["cache-control"], "no-store");
    assert_eq!(results[1].status(), 429);
    assert_eq!(results[1].headers()["retry-after"], "5");
    db.batch_execute("UPDATE lobby_credentials SET revoked_at = now()")
        .await
        .unwrap();
    send(&app, report(), 401).await;

    db.batch_execute(
        "UPDATE lobby_credentials
         SET revoked_at = NULL, expires_at = now() - interval '5 seconds'",
    )
    .await
    .unwrap();

    send(&app, report(), 401).await;
}

#[tokio::test]
#[ignore = "requires APIV3_TEST_DATABASE_URL"]
async fn lobby_distinguishes_first_report_timeout_maintenance_and_recovery() {
    let (app, db) = fixture().await;
    lobby(&app, &db).await;
    let status = "lobby/status";
    let (_, unknown) = get(&app, status, None, 200).await;
    assert_eq!(unknown["status"], "unknown");
    assert!(unknown["observedAt"].is_null());

    let report = || heartbeat("auth", "sample-auth", r#"{"status":"operational"}"#);
    send(&app, report(), 200).await;

    send(
        &app,
        heartbeat(
            "chat",
            "sample-chat",
            r#"{"status":"unavailable","reason":"offline"}"#,
        ),
        200,
    )
    .await;

    let (_, degraded) = get(&app, status, None, 200).await;
    assert_eq!(degraded["status"], "degraded");
    assert_eq!(degraded["degradedReason"], "offline");

    db.batch_execute(
        "UPDATE lobby_observations
         SET observed_at = now() - interval '87.3 seconds'
         WHERE status = 'operational'",
    )
    .await
    .unwrap();

    let (headers, upcoming) = get(&app, status, None, 200).await;
    assert_eq!(upcoming["services"][0]["slug"], "auth");
    assert_eq!(
        upcoming["validUntil"],
        upcoming["services"][0]["validUntil"]
    );

    assert_eq!(
        headers["cache-control"],
        "public, max-age=2, must-revalidate"
    );
    let tag = headers["etag"].to_str().unwrap();
    get(&app, status, Some(tag), 304).await;

    db.batch_execute(
        "UPDATE lobby_observations
         SET observed_at = now() - interval '2 days'
         WHERE status = 'operational'",
    )
    .await
    .unwrap();

    let (_, down) = get(&app, status, Some(tag), 200).await;
    assert_eq!(down["status"], "unavailable");
    assert_eq!(down["degradedReason"], "heartbeat_timeout");
    db.batch_execute("UPDATE lobby_services SET maintenance = critical")
        .await
        .unwrap();
    let (_, maintenance) = get(&app, status, None, 200).await;
    assert_eq!(maintenance["status"], "maintenance");
    assert!(maintenance["degradedReason"].is_null());

    db.batch_execute(
        "UPDATE lobby_services SET maintenance = false;
         UPDATE lobby_credentials SET last_used_at = NULL;
         UPDATE lobby_observations SET status = 'operational'",
    )
    .await
    .unwrap();

    send(&app, report(), 200).await;
    let (_, recovery) = get(&app, status, None, 200).await;
    assert_eq!(recovery["status"], "operational");

    db.batch_execute(
        "ALTER TABLE lobby_observations RENAME TO offline_observations;
         UPDATE lobby_credentials SET last_used_at = now() - interval '2 days'",
    )
    .await
    .unwrap();

    let (headers, unavailable) = get(&app, status, None, 200).await;
    assert_eq!(unavailable["status"], "unknown");
    assert_eq!(unavailable["degradedReason"], "heartbeat_store_unavailable");
    assert_eq!(headers["cache-control"], "no-store");
    assert!(!headers.contains_key("etag"));

    send(&app, report(), 503).await;
    db.batch_execute("ALTER TABLE offline_observations RENAME TO lobby_observations")
        .await
        .unwrap();
    send(&app, report(), 200).await;
}

use apiv3::content::editor::{Action, Editor, Schedule, ServiceSettings, Translation};
use chrono::{TimeDelta, Utc};
use uuid::Uuid;

fn translation(locale: &str, title: &str, reviewed: bool) -> Translation {
    Translation {
        locale: locale.to_string(),
        title: title.to_owned(),
        body_markdown: format!("Text for {title}"),
        actions: None,
        reviewed,
    }
}

async fn project(db: &Client) -> Uuid {
    db.query_one("SELECT id FROM projects WHERE slug = 'client'", &[])
        .await
        .unwrap()
        .get(0)
}

#[tokio::test]
#[ignore = "requires APIV3_TEST_DATABASE_URL"]
async fn announcement_edit_review_publication_and_archive_reach_the_client_only_after_commit() {
    let (app, mut db) = fixture().await;
    let project = project(&db).await;

    db.execute(
        "INSERT INTO channels (project_id, slug) VALUES ($1, 'stable')",
        &[&project],
    )
    .await
    .unwrap();

    let tx = db.transaction().await.unwrap();
    let editor = Editor::lock(&tx, project).await.unwrap();
    let draft = editor
        .create_announcement(&Schedule::default())
        .await
        .unwrap();
    let id = draft.id;
    assert!(editor.publish(id, 1).await.is_err());

    let mut settings = Schedule {
        pinned: true,
        channels: vec!["missing".into()],
        platforms: vec!["linux".into()],
        packages: vec!["rpm".into()],
        ..Schedule::default()
    };

    assert!(
        editor
            .save_announcement(id, 1, Some(&settings), None)
            .await
            .is_err()
    );

    settings.channels = vec!["stable".into()];
    settings.starts_at = Some(Utc::now() + TimeDelta::days(1));
    settings.ends_at = Some(Utc::now());

    assert!(
        editor
            .save_announcement(id, 1, Some(&settings), None)
            .await
            .is_err()
    );

    settings.starts_at = None;
    settings.ends_at = None;
    let mut original = translation("en_US", "News", false);
    original.actions = Some(vec![Action {
        label: "More".into(),
        url: "https://example.com".into(),
    }]);

    let saved = editor
        .save_announcement(id, 1, Some(&settings), Some(original))
        .await
        .unwrap();
    assert_eq!(saved.revision, 2);
    assert!(editor.publish(id, 2).await.is_err());

    let reviewed = editor
        .save_announcement(id, 2, None, Some(translation("en-US", "News", true)))
        .await
        .unwrap();
    assert_eq!(reviewed.source_revision, saved.source_revision);
    assert!(editor.archive(id, 2).await.is_err());

    let published = editor.publish(id, 3).await.unwrap();
    assert_eq!(published.revision, 4);

    let initial_date = editor.announcement(id).await.unwrap().published_at;
    assert!(editor.delete_draft(id, 4).await.is_err());
    assert!(editor.remove_translation(id, 4, "en-US").await.is_err());

    let copy = editor.copy_default(id, 4, "de").await.unwrap();
    assert_eq!(copy.revision, 5);

    let path = "announcements?channel=stable&package=rpm&platform=linux&locale=de";
    let (empty, before) = get(&app, path, None, 200).await;
    assert_eq!(before["items"], json!([]));
    tx.commit().await.unwrap();

    let (headers, fallback) = get(&app, path, Some(empty["etag"].to_str().unwrap()), 200).await;
    assert_eq!(fallback["items"][0]["locale"], "en-US");
    assert_eq!(fallback["items"][0]["availableLocales"], json!(["en-US"]));
    assert_eq!(fallback["items"][0]["actions"][0]["label"], "More");
    assert_eq!(fallback["items"][0]["pinned"], true);

    let tx = db.transaction().await.unwrap();
    let editor = Editor::lock(&tx, project).await.unwrap();
    editor
        .save_announcement(id, 5, None, Some(translation("de", "Neu", true)))
        .await
        .unwrap();
    tx.rollback().await.unwrap();

    let tag = headers["etag"].to_str().unwrap();
    get(&app, path, Some(tag), 304).await;

    let tx = db.transaction().await.unwrap();
    let editor = Editor::lock(&tx, project).await.unwrap();
    let changed = editor
        .save_announcement(id, 5, None, Some(translation("de", "Neu", true)))
        .await
        .unwrap();
    assert_eq!(changed.source_revision, saved.source_revision);
    assert_eq!(changed.revision, 6);
    tx.commit().await.unwrap();

    let (published, visible) = get(&app, path, Some(tag), 200).await;
    assert_eq!(visible["items"][0]["title"], "Neu");
    assert_eq!(visible["items"][0]["fallbackUsed"], false);

    let tx = db.transaction().await.unwrap();
    let editor = Editor::lock(&tx, project).await.unwrap();
    editor.archive(id, 6).await.unwrap();
    tx.commit().await.unwrap();

    let (_, hidden) = get(&app, path, Some(published["etag"].to_str().unwrap()), 200).await;
    assert_eq!(hidden["items"], json!([]));

    let tx = db.transaction().await.unwrap();
    let editor = Editor::lock(&tx, project).await.unwrap();
    editor.publish(id, 7).await.unwrap();
    assert_eq!(
        editor.announcement(id).await.unwrap().published_at,
        initial_date
    );

    let discarded = editor
        .create_announcement(&Schedule::default())
        .await
        .unwrap();
    editor.delete_draft(discarded.id, 1).await.unwrap();
    assert!(editor.announcement(discarded.id).await.is_err());
    tx.commit().await.unwrap();
}

#[tokio::test]
#[ignore = "requires APIV3_TEST_DATABASE_URL"]
async fn changing_default_language_rebases_translation_revisions_and_protects_the_last_translation()
{
    let (app, mut db) = fixture().await;
    let project = project(&db).await;

    let tx = db.transaction().await.unwrap();
    let mut editor = Editor::lock(&tx, project).await.unwrap();
    let id = editor
        .create_announcement(&Schedule::default())
        .await
        .unwrap()
        .id;

    editor
        .save_announcement(id, 1, None, Some(translation("en-US", "News", true)))
        .await
        .unwrap();

    editor
        .save_announcement(id, 2, None, Some(translation("pt-BR", "Aviso", true)))
        .await
        .unwrap();
    editor.publish(id, 3).await.unwrap();
    let langs = ["en-US", "pt-BR", "de"].map(String::from);

    assert!(
        editor
            .set_languages("en-US", &["en-US", "en_us"].map(String::from))
            .await
            .is_err()
    );

    assert!(
        editor
            .set_languages("en-US", &["en-US".into()])
            .await
            .is_err()
    );

    editor.set_languages("pt_br", &langs).await.unwrap();
    let item = editor.announcement(id).await.unwrap();
    assert_eq!(item.version.revision, 5);

    for t in item.translations {
        assert_eq!(
            t.source_revision < item.version.source_revision,
            t.locale != "pt-BR"
        );
    }

    assert!(editor.remove_translation(id, 4, "en-US").await.is_err());

    editor.set_languages("de", &langs).await.unwrap();
    editor.remove_translation(id, 6, "en-US").await.unwrap();
    assert!(editor.remove_translation(id, 7, "pt-BR").await.is_err());

    assert!(
        editor
            .save_announcement(id, 7, None, Some(translation("pt-BR", "Aviso", false)))
            .await
            .is_err()
    );

    editor
        .set_languages("de", &["pt-BR".into(), "de".into()])
        .await
        .unwrap();

    assert!(
        editor
            .save_announcement(id, 7, None, Some(translation("en-US", "News", true)))
            .await
            .is_err()
    );

    tx.commit().await.unwrap();

    let (_, page) = get(&app, "announcements", None, 200).await;
    assert_eq!(page["requestedLocale"], "de");
    assert_eq!(page["items"][0]["title"], "Aviso");
}

#[tokio::test]
#[ignore = "requires APIV3_TEST_DATABASE_URL"]
async fn managing_lobby_services_issues_once_revokes_and_cleans_up_observations_within_the_project()
{
    let (app, mut db) = fixture().await;
    let project = project(&db).await;

    let other: Uuid = db
        .query_one(
            "INSERT INTO projects (organization_id, slug)
             SELECT id, 'other'
             FROM organizations
             RETURNING id",
            &[],
        )
        .await
        .unwrap()
        .get(0);

    let tx = db.transaction().await.unwrap();
    let editor = Editor::lock(&tx, project).await.unwrap();
    let mut settings = ServiceSettings {
        name: "Auth".into(),
        critical: true,
        maintenance: false,
        stale_after_seconds: 60,
    };

    let service = editor.create_service("auth", &settings).await.unwrap();
    assert!(editor.create_service("auth", &settings).await.is_err());

    assert!(
        editor
            .issue_credential(service, Some(Utc::now() - TimeDelta::days(1)))
            .await
            .is_err()
    );

    let issued = editor
        .issue_credential(service, Some(Utc::now() + TimeDelta::days(1)))
        .await
        .unwrap();
    let info = editor.credentials(service).await.unwrap();
    assert!(issued.token.starts_with(&info[0].token_prefix));

    assert!(
        !serde_json::to_string(&info)
            .unwrap()
            .contains(&issued.token)
    );

    let another = Editor::lock(&tx, other).await.unwrap();
    assert!(another.issue_credential(service, None).await.is_err());
    assert!(another.revoke_credential(service, issued.id).await.is_err());
    assert!(another.update_service(service, &settings).await.is_err());
    assert!(another.delete_service(service).await.is_err());
    tx.commit().await.unwrap();

    let report = || heartbeat("auth", &issued.token, r#"{"status":"operational"}"#);
    send(&app, report(), 200).await;
    assert_eq!(
        get(&app, "lobby/status", None, 200).await.1["status"],
        "operational"
    );

    let tx = db.transaction().await.unwrap();
    let editor = Editor::lock(&tx, project).await.unwrap();
    settings.maintenance = true;
    editor.update_service(service, &settings).await.unwrap();
    editor.revoke_credential(service, issued.id).await.unwrap();
    let info = editor.credentials(service).await.unwrap();
    assert!(info[0].last_used_at.is_some() && info[0].revoked_at.is_some());
    assert!(editor.services().await.unwrap()[0].settings.maintenance);
    tx.commit().await.unwrap();

    send(&app, report(), 401).await;
    assert_eq!(
        get(&app, "lobby/status", None, 200).await.1["status"],
        "maintenance"
    );

    let tx = db.transaction().await.unwrap();
    let editor = Editor::lock(&tx, project).await.unwrap();
    editor.delete_service(service).await.unwrap();
    tx.commit().await.unwrap();

    assert_eq!(
        get(&app, "lobby/status", None, 200).await.1["degradedReason"],
        "no_services"
    );
    send(&app, report(), 404).await;

    let count: i64 = db
        .query_one(
            "SELECT (SELECT count(*) FROM lobby_observations)
                  + (SELECT count(*) FROM lobby_credentials)",
            &[],
        )
        .await
        .unwrap()
        .get(0);

    assert_eq!(count, 0);
}

#[tokio::test]
#[ignore = "requires APIV3_TEST_DATABASE_URL"]
async fn concurrent_language_removal_cannot_orphan_a_new_translation() {
    let (_app, mut db) = fixture().await;
    let mut other = Client::pool(&db).unwrap().get().await.unwrap();
    let project = project(&db).await;

    let tx = db.transaction().await.unwrap();
    let draft = Editor::lock(&tx, project)
        .await
        .unwrap()
        .create_announcement(&Schedule::default())
        .await
        .unwrap();

    tx.commit().await.unwrap();

    let save = async {
        let tx = db.transaction().await.unwrap();
        let editor = Editor::lock(&tx, project).await.unwrap();
        let saved = editor
            .save_announcement(draft.id, 1, None, Some(translation("de", "Neu", true)))
            .await
            .is_ok();
        tx.commit().await.unwrap();

        saved
    };

    let remove = async {
        let tx = other.transaction().await.unwrap();
        let mut editor = Editor::lock(&tx, project).await.unwrap();
        let removed = editor
            .set_languages("en-US", &["en-US".into()])
            .await
            .is_ok();
        tx.commit().await.unwrap();

        removed
    };

    let (saved, removed) = tokio::join!(save, remove);
    assert_ne!(saved, removed);

    let row = db
        .query_one(
            "SELECT 'de' = ANY(locales),
                    EXISTS (SELECT 1 FROM announcement_translations WHERE locale = 'de')
             FROM projects",
            &[],
        )
        .await
        .unwrap();

    assert_eq!(row.get::<_, bool>(0), saved);
    assert_eq!(row.get::<_, bool>(1), saved);
}

#[tokio::test]
#[ignore = "requires APIV3_TEST_DATABASE_URL"]
async fn stale_reviewed_translation_remains_public_until_review_is_withdrawn() {
    let (app, mut db) = fixture().await;
    let project = project(&db).await;

    let tx = db.transaction().await.unwrap();
    let editor = Editor::lock(&tx, project).await.unwrap();
    let id = editor
        .create_announcement(&Schedule::default())
        .await
        .unwrap()
        .id;

    editor
        .save_announcement(id, 1, None, Some(translation("en-US", "Notice", true)))
        .await
        .unwrap();

    editor
        .save_announcement(id, 2, None, Some(translation("de", "Hinweis", true)))
        .await
        .unwrap();
    editor.publish(id, 3).await.unwrap();
    tx.commit().await.unwrap();

    let path = "announcements?locale=de";
    let (_, before) = get(&app, path, None, 200).await;
    assert_eq!(before["items"][0]["title"], "Hinweis");

    let tx = db.transaction().await.unwrap();
    let editor = Editor::lock(&tx, project).await.unwrap();
    editor
        .save_announcement(id, 4, None, Some(translation("en-US", "Revised", true)))
        .await
        .unwrap();
    let item = editor.announcement(id).await.unwrap();
    let old = item.translations.iter().find(|t| t.locale == "de").unwrap();
    assert!(old.source_revision < item.version.source_revision && old.reviewed_at.is_some());
    tx.commit().await.unwrap();

    let (headers, after) = get(&app, path, None, 200).await;
    assert_eq!(before, after);

    let tx = db.transaction().await.unwrap();
    let editor = Editor::lock(&tx, project).await.unwrap();
    editor
        .save_announcement(id, 5, None, Some(translation("de", "Aktualisiert", false)))
        .await
        .unwrap();

    assert!(
        editor
            .save_announcement(id, 6, None, Some(translation("en-US", "Revised", false)))
            .await
            .is_err()
    );

    tx.commit().await.unwrap();

    let (_, fallback) = get(&app, path, Some(headers["etag"].to_str().unwrap()), 200).await;
    assert_eq!(fallback["items"][0]["title"], "Revised");
    assert_eq!(fallback["items"][0]["availableLocales"], json!(["en-US"]));
    assert_eq!(fallback["items"][0]["fallbackUsed"], true);
}
