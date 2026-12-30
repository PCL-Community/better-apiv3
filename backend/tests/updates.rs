mod common;

use apiv3::{AppState, config::Config, db, router};
use axum::{
    Router,
    body::{Body, to_bytes},
    http::{HeaderMap, Request},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use chrono::{TimeDelta, Utc};
use deadpool_postgres::Pool;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tower::ServiceExt;
use uuid::Uuid;

async fn get(app: &Router, path: &str, tag: Option<&str>, status: u16) -> (HeaderMap, Vec<u8>) {
    let mut req = Request::get(path).header("x-request-id", "migration-check");

    if let Some(tag) = tag {
        req = req.header("if-none-match", tag);
    }

    let response = app
        .clone()
        .oneshot(req.body(Body::empty()).unwrap())
        .await
        .unwrap();
    let (parts, body) = response.into_parts();
    let bytes = to_bytes(body, 1024 * 1024).await.unwrap();

    assert_eq!(
        parts.status.as_u16(),
        status,
        "{}",
        String::from_utf8_lossy(&bytes)
    );

    assert_eq!(parts.headers["x-request-id"], "migration-check");

    if status == 304 {
        assert!(bytes.is_empty());
    }

    if status >= 400 && !path.starts_with("/v3/ready?scope=deployment") && path != "/v3/ready" {
        assert_eq!(
            parts.headers["content-type"],
            "application/problem+json; charset=utf-8"
        );
        assert_eq!(parts.headers["cache-control"], "no-store");

        let problem: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(problem["requestId"], "migration-check");
        assert_eq!(problem["status"], status);
    }

    (parts.headers, bytes.to_vec())
}

const HEAD: &str = "/v3/acme/app/channels/stable/head";

async fn wait_for_quota_window() {
    let millis = Utc::now().timestamp_millis().rem_euclid(60_000);
    if millis >= 58_000 {
        tokio::time::sleep(std::time::Duration::from_millis((60_010 - millis) as u64)).await;
    }
}

struct Sample {
    index: String,
    envelope: Vec<u8>,
}

async fn seed(pool: &Pool) -> Sample {
    let db = pool.get().await.unwrap();

    db.batch_execute(
        r#"
            INSERT INTO organizations (slug) VALUES ('acme');

            INSERT INTO projects (organization_id, slug) SELECT id, 'app' FROM organizations;

            INSERT INTO channels (project_id, slug) SELECT id, 'stable' FROM projects;

            INSERT INTO release_indexes (project_id, channel_id, release_id, body)
            SELECT project_id, id, gen_random_uuid(), convert_to('{  "items" : [] }', 'UTF8')
            FROM channels
        "#,
    )
    .await
    .unwrap();

    let row = db
        .query_one(
            "SELECT p.organization_id, i.project_id, i.channel_id, i.release_id, i.digest,
                    octet_length(i.body)
             FROM release_indexes i
             JOIN projects p ON p.id = i.project_id",
            &[],
        )
        .await
        .unwrap();
    let digest = row.get::<_, String>(4);
    let mut first = vec![];

    for sequence in 1..=3i64 {
        let issued = Utc::now() - TimeDelta::days(1);
        let expires = if sequence == 2 {
            Utc::now() - TimeDelta::seconds(1)
        } else {
            Utc::now() + TimeDelta::hours(1)
        };

        let payload = json!({
            "orgId": row.get::<_, Uuid>(0),
            "projectId": row.get::<_, Uuid>(1),
            "channelId": row.get::<_, Uuid>(2),
            "releaseId": row.get::<_, Uuid>(3),
            "project": "app",
            "channel": "stable",
            "epoch": 1,
            "sequence": sequence,
            "policyVersion": 1,
            "operation": "publish",
            "issuedAt": issued,
            "expiresAt": expires,
            "index": {"sha256": digest, "bytes": row.get::<_, i32>(5)},
        });

        let envelope = if sequence == 3 {
            b"{}".to_vec()
        } else {
            format!(
                "{{  \"payload\" : \"{}\" }}\n",
                STANDARD.encode(payload.to_string())
            )
            .into_bytes()
        };

        db.execute(
            "INSERT INTO signed_heads (
                 project_id, channel_id, release_id, index_digest, epoch, sequence,
                 policy_version, action, envelope
             )
             SELECT project_id, channel_id, release_id, digest, 1, $1, 1, 'publish', $2
             FROM release_indexes",
            &[&sequence, &envelope],
        )
        .await
        .unwrap();

        if sequence == 1 {
            first = envelope;
        }
    }

    db.batch_execute(
        "INSERT INTO active_heads (channel_id, project_id, epoch, sequence)
         SELECT id, project_id, 1, 1
         FROM channels",
    )
    .await
    .unwrap();

    Sample {
        index: format!("/v3/acme/app/indexes/{digest}.json"),
        envelope: first,
    }
}

#[tokio::test]
#[ignore = "requires APIV3_TEST_DATABASE_URL"]
async fn publication_withdrawal_and_expiry_take_precedence_over_validators() {
    let (app, db) = common::setup().await;
    let sample = seed(&db).await;
    let conn = db.get().await.unwrap();

    get(&app, &sample.index, Some("*"), 404).await;
    get(&app, HEAD, Some("*"), 404).await;

    conn.batch_execute("UPDATE release_indexes SET published_at = now()")
        .await
        .unwrap();
    let (h, bytes) = get(&app, HEAD, None, 200).await;
    assert_eq!(bytes, sample.envelope);

    let initial = h["etag"].to_str().unwrap();
    assert_eq!(
        initial,
        format!("\"{}\"", hex::encode(Sha256::digest(&bytes)))
    );

    let (headers, raw) = get(&app, &sample.index, None, 200).await;
    assert_eq!(raw, b"{  \"items\" : [] }");

    let tag = headers["etag"].to_str().unwrap();

    get(
        &app,
        &sample.index,
        Some(&format!("\"unrelated\", W/{tag}")),
        304,
    )
    .await;

    conn.batch_execute(
        "INSERT INTO delegations (project_id, revision, bundle, expires_at)
         SELECT id, 1, 'bundle', now() + interval '1 day'
         FROM projects;
         UPDATE active_heads SET delegation_digest = (SELECT digest FROM delegations)",
    )
    .await
    .unwrap();

    let (h, new) = get(&app, HEAD, Some(initial), 200).await;
    assert_eq!(new, bytes);
    assert_ne!(h["etag"], initial);

    let delegate = h["x-apiv3-delegation"].to_str().unwrap();
    let tag = h["etag"].to_str().unwrap();
    let (cached, _) = get(&app, HEAD, Some(tag), 304).await;
    assert_eq!(cached["x-apiv3-delegation"], delegate);

    assert_eq!(
        get(
            &app,
            &format!("/v3/acme/app/delegations/{delegate}.json"),
            None,
            200
        )
        .await
        .1,
        b"bundle"
    );

    for (seq, code) in [(2i64, "HEAD_EXPIRED"), (3, "HEAD_INVALID")] {
        conn.execute("UPDATE active_heads SET sequence = $1", &[&seq])
            .await
            .unwrap();
        let (_, data) = get(&app, HEAD, Some("*"), 503).await;
        assert_eq!(
            serde_json::from_slice::<Value>(&data).unwrap()["code"],
            code
        );
    }

    conn.batch_execute(
        "UPDATE active_heads SET sequence = 1;
         UPDATE projects SET visibility = 'private'",
    )
    .await
    .unwrap();

    get(&app, HEAD, Some(tag), 404).await;
    get(&app, &sample.index, Some("*"), 404).await;

    get(
        &app,
        &format!("/v3/acme/app/delegations/{delegate}.json"),
        Some("*"),
        404,
    )
    .await;
}

#[tokio::test]
#[ignore = "requires APIV3_TEST_DATABASE_URL"]
async fn startup_detects_schema_mismatch_and_refuses_history_changes() {
    let db = common::database().await;
    db::migrate(&db).await.unwrap();
    let conn = db.get().await.unwrap();

    conn.batch_execute("UPDATE apiv3_schema SET digest = 'changed' WHERE version = 1")
        .await
        .unwrap();

    assert!(db::require_current(&db).await.is_err());
    assert!(db::migrate(&db).await.is_err());
}

#[tokio::test]
#[ignore = "requires APIV3_TEST_DATABASE_URL"]
async fn readiness_recovers_without_spending_the_public_allowance() {
    let pool = common::database().await;
    let dir = std::env::temp_dir().join(Uuid::new_v4().to_string());
    let config = Config {
        public_per_minute: 2,
        object_root: Some(dir.clone()),
        ..Default::default()
    };

    let app = router(AppState::new(pool.clone(), config, None).unwrap());
    get(&app, "/v3/ready", None, 503).await;

    std::fs::create_dir(&dir).unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(280)).await;
    get(&app, "/v3/ready", None, 200).await;
    get(&app, "/v3/ready?scope=deployment", None, 503).await;
    get(&app, "/v3/ready?scope=other", None, 400).await;

    wait_for_quota_window().await;
    get(&app, "/v3/acme/app/indexes/bad.json", None, 400).await;
    get(&app, HEAD, None, 404).await;
    let (headers, body) = get(&app, "/v3/acme/app/announcements", None, 429).await;
    let error: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(error["code"], "RATE_LIMITED");
    assert_eq!(
        error["retryAfter"].to_string(),
        headers["retry-after"].to_str().unwrap()
    );

    pool.close();
    tokio::time::sleep(std::time::Duration::from_millis(280)).await;
    get(&app, "/v3/ready", None, 503).await;
    get(&app, "/v3/health", None, 200).await;

    std::fs::remove_dir(dir).unwrap();
}

#[tokio::test]
#[ignore = "requires APIV3_TEST_DATABASE_URL and APIV3_TEST_REDIS_URL"]
async fn redis_quota_is_shared_across_processes_and_isolated_by_namespace() {
    let pool = common::database().await;
    let client = redis::Client::open(std::env::var("APIV3_TEST_REDIS_URL").unwrap()).unwrap();

    let instance = |namespace: String| {
        router(
            AppState::new(
                pool.clone(),
                Config {
                    public_per_minute: 2,
                    namespace,
                    object_root: Some(std::env::temp_dir()),
                    ..Default::default()
                },
                Some(client.clone()),
            )
            .unwrap(),
        )
    };

    let prefix = Uuid::new_v4().to_string();
    let a = instance(prefix.clone());
    let b = instance(prefix);
    let c = instance(Uuid::new_v4().to_string());
    get(&a, "/v3/ready?scope=deployment", None, 200).await;

    wait_for_quota_window().await;
    get(&a, HEAD, None, 404).await;
    get(&b, HEAD, None, 404).await;
    get(&a, HEAD, None, 429).await;
    get(&c, HEAD, None, 404).await;
}

#[tokio::test]
#[ignore = "requires APIV3_TEST_DATABASE_URL"]
async fn metadata_uses_ce_project_root_and_tracks_language_and_visibility_changes() {
    let (app, db) = common::setup().await;
    let conn = db.get().await.unwrap();

    conn.batch_execute(
        "INSERT INTO organizations (slug, name) VALUES ('lab', 'Lab');

         INSERT INTO projects (organization_id, slug, name)
         SELECT id, 'app', 'App'
         FROM organizations;

         INSERT INTO channels (project_id, slug, name)
         SELECT id, 'stable', 'Release'
         FROM projects;

         INSERT INTO project_targets (project_id, platform, arch, package_format, delivery)
         SELECT id, 'linux', 'arm64', 'rpm', 'package_repo'
         FROM projects;",
    )
    .await
    .unwrap();

    let root = "/v3/lab/app/";
    let (headers, bytes) = get(&app, root, None, 200).await;
    let tag = headers["etag"].to_str().unwrap();
    let data: Value = serde_json::from_slice(&bytes).unwrap();

    assert_eq!(
        data["targets"][0],
        json!({
            "arch": "arm64",
            "platform": "linux",
            "packageFormat": "rpm",
            "delivery": "package_repo",
            "label": null,
        })
    );

    assert_eq!(data["channels"][0]["name"], "Release");

    get(&app, root.trim_end_matches('/'), Some(tag), 304).await;

    conn.batch_execute("UPDATE projects SET locales = '{zh-CN,en-US}', default_locale = 'zh-CN'")
        .await
        .unwrap();

    let (headers, new) = get(&app, root, Some(tag), 200).await;
    assert_eq!(
        serde_json::from_slice::<Value>(&new).unwrap()["project"]["defaultLocale"],
        "zh-CN"
    );

    conn.batch_execute("UPDATE projects SET visibility = 'private'")
        .await
        .unwrap();
    get(&app, root, Some(headers["etag"].to_str().unwrap()), 404).await;
}
