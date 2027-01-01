use super::*;
use axum::{
    Form,
    body::{Body, to_bytes},
    http::{Request, StatusCode},
};
use serde::Deserialize;
use serde_json::json;
use tower::ServiceExt;
use uuid::Uuid;
use webauthn_authenticator_rs::{WebauthnAuthenticator, softpasskey::SoftPasskey};

pub(super) async fn enroll(app: &Router, db: &Pool, token: &str) -> SoftPasskey {
    let mut key = SoftPasskey::new(true);
    let code = crate::passkeys::issue_enrollment(db, 71, false)
        .await
        .unwrap();
    let data = json!({"label": "Test key", "code": code}).to_string();
    let challenge =
        body(request(app, "/control/security/register", token, Some(&data), 200).await).await;
    let response = key
        .do_registration(
            "http://localhost:3400".parse().unwrap(),
            serde_json::from_value(challenge["options"].clone()).unwrap(),
        )
        .unwrap();

    let finish = json!({"label": "Test key", "response": response}).to_string();
    request(app, "/control/security/finish", token, Some(&finish), 200).await;
    key
}

pub(super) fn confirm(device: &mut SoftPasskey, challenge: Value) -> Value {
    let options = serde_json::from_value(challenge["options"].clone()).unwrap();
    let proof = device
        .do_authentication("http://localhost:3400".parse().unwrap(), options)
        .unwrap();
    json!(proof)
}

#[derive(Deserialize)]
struct TokenRequest {
    code_verifier: String,
    code: String,
}

pub(crate) async fn console(allowed: bool) -> (Router, Pool) {
    console_with(allowed, None).await
}

pub(super) async fn console_with(
    allowed: bool,
    git: Option<Arc<crate::release::github::Git>>,
) -> (Router, Pool) {
    let url = env::var("APIV3_TEST_DATABASE_URL").unwrap();
    assert!(
        url.parse::<tokio_postgres::Config>()
            .unwrap()
            .get_dbname()
            .is_some_and(|s| s.ends_with("_test"))
    );

    let schema = format!("auth_{}", Uuid::new_v4().simple());
    let setup = crate::db::pool(&url, 1, None).unwrap();

    setup
        .get()
        .await
        .unwrap()
        .batch_execute(&format!("CREATE SCHEMA {schema}"))
        .await
        .unwrap();

    let db = crate::db::pool(&url, 6, Some(&schema)).unwrap();
    {
        // All test schemas share a PostgreSQL advisory lock. Queue before the statement timeout starts.
        static MIGRATIONS: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
        let _guard = MIGRATIONS.lock().await;
        crate::db::migrate(&db).await.unwrap();
    }

    let mock = Router::new()
        .route(
            "/login/oauth/access_token",
            post(|Form(input): Form<TokenRequest>| async move {
                use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};

                if input.code
                    != URL_SAFE_NO_PAD.encode(crate::identity::digest(&input.code_verifier))
                {
                    return Json(json!({"error": "code_verifier_incorrect"}));
                }

                Json(json!({"access_token": "fixture-token", "token_type": "bearer"}))
            }),
        )
        .route(
            "/user",
            get(|| async { Json(json!({"login": "tester", "id": 71})) }),
        );

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let provider = Github::for_test(
        format!("http://{}", listener.local_addr().unwrap())
            .parse()
            .unwrap(),
    )
    .unwrap();
    tokio::spawn(async move { axum::serve(listener, mock).await.unwrap() });

    let options = ConsoleConfig {
        origin: "http://localhost:3400".into(),
        assets: "../console/dist".into(),
        allowed_github_ids: if allowed { vec![71] } else { vec![] },
        require_all_rules: false,
        require_passkey: false,
        sudo_timeout_minutes: 15,
    };

    let mut state = Control::new(
        db.clone(),
        Config::default(),
        options,
        provider,
        [42; 32],
        None,
    )
    .unwrap();

    if git.is_some() {
        state.config.release = Some(crate::config::ReleaseConfig {
            public_base_url: "https://updates.example.org".into(),
            build_app: crate::config::AppIdentity {
                id: 11,
                slug: "test-build".into(),
            },
            release_app: Some(crate::config::AppIdentity {
                id: 22,
                slug: "test-release".into(),
            }),
        });
    }

    state.git = git;
    let public = crate::router(crate::AppState::new(db.clone(), Config::default(), None).unwrap());
    (public.merge(api(Arc::new(state))), db)
}

pub(crate) async fn request(
    app: &Router,
    path: &str,
    cookie: &str,
    data: Option<&str>,
    expected: u16,
) -> Response {
    let req = if let Some(data) = data {
        let content_type = if path == "/control/login" {
            "application/x-www-form-urlencoded"
        } else {
            "application/json"
        };

        Request::post(path)
            .header(header::ORIGIN, "http://localhost:3400")
            .header(header::COOKIE, cookie)
            .header(header::CONTENT_TYPE, content_type)
            .body(Body::from(data.to_string()))
            .unwrap()
    } else {
        Request::get(path)
            .header(header::COOKIE, cookie)
            .body(Body::empty())
            .unwrap()
    };

    let r = app.clone().oneshot(req).await.unwrap();
    assert_eq!(r.status().as_u16(), expected, "{path}");
    assert!(
        !r.headers()
            .contains_key(header::ACCESS_CONTROL_ALLOW_ORIGIN)
    );
    assert_eq!(r.headers()[header::CACHE_CONTROL], "no-store");

    r
}

pub(crate) fn cookie(response: &Response) -> String {
    let raw = response.headers()[header::SET_COOKIE].to_str().unwrap();
    assert!(raw.contains("HttpOnly") && raw.contains("SameSite=Lax"));
    raw.split(';').next().unwrap().to_string()
}

pub(crate) async fn login(app: &Router) -> Response {
    let init = request(
        app,
        "/control/login",
        "",
        Some("destination=%2Fadmin%2Fsecurity"),
        303,
    )
    .await;

    let begin = url::Url::parse(init.headers()[header::LOCATION].to_str().unwrap()).unwrap();
    let query = begin
        .query_pairs()
        .collect::<std::collections::HashMap<_, _>>();
    assert_eq!(query["code_challenge_method"], "S256");

    let callback = format!(
        "/control/callback?code={}&state={}",
        query["code_challenge"], query["state"]
    );
    let nonce = cookie(&init);
    let result = request(app, &callback, &nonce, None, 303).await;

    let retry = request(app, &callback, &nonce, None, 303).await;
    assert_eq!(
        retry.headers()[header::LOCATION],
        "/login?error=state_mismatch"
    );

    result
}

pub(crate) async fn body(res: Response) -> Value {
    serde_json::from_slice(&to_bytes(res.into_body(), 1024 * 1024).await.unwrap()).unwrap()
}

#[tokio::test]
#[ignore = "requires APIV3_TEST_DATABASE_URL"]
async fn sign_in_authorize_commit_and_sign_out() {
    let (app, db) = console(true).await;
    let missing = request(&app, "/control/me", "", None, 401).await;
    assert_eq!(body(missing).await["code"], "UNAUTHENTICATED");

    let response = login(&app).await;
    assert_eq!(response.headers()[header::LOCATION], "/admin/security");

    let token = cookie(&response);
    let me = body(request(&app, "/control/me", &token, None, 200).await).await;
    assert_eq!(me["user"]["login"], "tester");
    assert_eq!(me["organizations"], json!([]));

    let org = access::bootstrap_owner(&db, 71, "lab", "Lab")
        .await
        .unwrap();
    let conn = db.get().await.unwrap();

    let project: Uuid = conn
        .query_one(
            "INSERT INTO projects (organization_id, slug) VALUES ($1, 'client') RETURNING id",
            &[&org],
        )
        .await
        .unwrap()
        .get(0);

    let path = format!("/control/organizations/{org}");
    let data = body(request(&app, &path, &token, None, 200).await).await;
    assert_eq!(data["projects"][0]["id"], project.to_string());
    assert_eq!(data["role"], "owner");

    let details = body(
        request(
            &app,
            &format!("/control/projects/{project}"),
            &token,
            None,
            200,
        )
        .await,
    )
    .await;

    assert_eq!(details["organization_id"], org.to_string());

    let change = json!({
        "edit": {
            "kind": "add_rule",
            "target": {"user": 72},
            "role": "editor"
        },
        "policy_version": data["policy_version"]
    })
    .to_string();

    let path = format!("{path}/access");
    request(&app, &path, &token, Some(&change), 428).await;
    let mut key = enroll(&app, &db, &token).await;
    let prompt = body(request(&app, &path, &token, Some(&change), 200).await).await;
    assert_eq!(prompt["sudoTimeoutMinutes"], 15);
    let mut renewed: Value = serde_json::from_str(&change).unwrap();
    renewed["proof"] = confirm(&mut key, prompt);
    request(&app, &path, &token, Some(&renewed.to_string()), 200).await;
    request(&app, &path, &token, Some(&change), 409).await;

    let after = body(request(&app, &format!("{path}?list=rules"), &token, None, 200).await).await;
    assert_eq!(after["rules"].as_array().unwrap().len(), 1);

    let sudo = format!("/control/organizations/{org}/sudo");
    conn.batch_execute("UPDATE sessions SET refreshed_at = now() - interval '6 minutes'")
        .await
        .unwrap();
    let status = body(request(&app, &sudo, &token, None, 200).await).await;
    assert!((1..=900).contains(&status["remainingSeconds"].as_i64().unwrap()));
    assert!(
        conn.query_one(
            "SELECT refreshed_at < now() - interval '5 minutes' FROM sessions",
            &[]
        )
        .await
        .unwrap()
        .get::<_, bool>(0)
    );

    let new_token = cookie(&login(&app).await);
    let status = body(request(&app, &sudo, &new_token, None, 200).await).await;
    assert_eq!(status["remainingSeconds"], 0);
    let security = body(request(&app, "/control/security", &new_token, None, 200).await).await;
    assert_eq!(security["sessions"].as_array().unwrap().len(), 2);

    request(
        &app,
        "/control/security/revoke",
        &new_token,
        Some("{}"),
        200,
    )
    .await;

    request(&app, "/control/me", &token, None, 401).await;
    request(&app, "/control/logout", &new_token, Some(""), 204).await;
    request(&app, "/control/me", &new_token, None, 401).await;
}

#[tokio::test]
#[ignore = "requires APIV3_TEST_DATABASE_URL"]
async fn origin_and_admission_checked_before_creating_session() {
    let (app, db) = console(false).await;
    let req = Request::post("/control/login").body(Body::empty()).unwrap();
    assert_eq!(
        app.clone().oneshot(req).await.unwrap().status(),
        StatusCode::FORBIDDEN
    );

    let res = login(&app).await;
    assert_eq!(
        res.headers()[header::LOCATION],
        "/login?error=LOGIN_NOT_ELIGIBLE"
    );

    let row = db
        .get()
        .await
        .unwrap()
        .query_one(
            "SELECT
                 (SELECT count(*) FROM sessions),
                 (SELECT count(*) FROM audit_events WHERE action = 'auth.login_denied')",
            &[],
        )
        .await
        .unwrap();
    assert_eq!((row.get::<_, i64>(0), row.get::<_, i64>(1)), (0, 1));
}

#[tokio::test]
#[ignore = "requires APIV3_TEST_DATABASE_URL"]
async fn refreshed_session_still_observes_absolute_deadline() {
    let (app, db) = console(true).await;
    let token = cookie(&login(&app).await);
    let conn = db.get().await.unwrap();

    conn.batch_execute(
        "UPDATE sessions
         SET
             created_at = now() - interval '11 hours 50 minutes',
             refreshed_at = now() - interval '6 minutes'",
    )
    .await
    .unwrap();

    request(&app, "/control/me", &token, None, 200).await;
    let row = conn
        .query_one(
            "SELECT expires_at = created_at + interval '12 hours' FROM sessions",
            &[],
        )
        .await
        .unwrap();
    assert!(row.get::<_, bool>(0));

    conn.batch_execute("UPDATE sessions SET created_at = now() - interval '13 hours'")
        .await
        .unwrap();

    request(&app, "/control/me", &token, None, 401).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires the built console, apiv3ctl, Playwright and APIV3_TEST_DATABASE_URL"]
async fn browser() {
    let (_, db) = console(true).await;
    let conn = db.get().await.unwrap();

    let schema: String = conn
        .query_one("SELECT current_schema()::text", &[])
        .await
        .unwrap()
        .get(0);

    let mut test_db = url::Url::parse(&env::var("APIV3_TEST_DATABASE_URL").unwrap()).unwrap();
    test_db
        .query_pairs_mut()
        .append_pair("options", &format!("-csearch_path={schema}"));

    conn.batch_execute("INSERT INTO identities (github_id, login) VALUES (71, 'tester')")
        .await
        .unwrap();

    let org = access::bootstrap_owner(&db, 71, "lab", "Test organization")
        .await
        .unwrap();

    conn.execute(
        "INSERT INTO projects (organization_id, slug, name) VALUES ($1, 'desktop', 'Desktop')",
        &[&org],
    )
    .await
    .unwrap();

    drop(conn);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let test = env::var("APIV3_BROWSER_TEST").unwrap_or_else(|_| "security".into());
    let vite = test == "development" || env::var("APIV3_BROWSER_VITE").as_deref() == Ok("1");
    let port = if vite {
        std::net::TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port()
    } else {
        addr.port()
    };
    let origin = format!("http://localhost:{port}");
    let provider = Github::browser_test(
        format!("http://{addr}").parse().unwrap(),
        origin.parse().unwrap(),
    );

    let options = ConsoleConfig {
        origin: origin.clone(),
        assets: "../console/dist".into(),
        allowed_github_ids: vec![71],
        require_all_rules: false,
        require_passkey: false,
        sudo_timeout_minutes: 7,
    };

    let mut state = Control::new(
        db.clone(),
        Config::default(),
        options,
        provider,
        [56; 32],
        None,
    )
    .unwrap();

    let public = crate::router(crate::AppState::new(db.clone(), Config::default(), None).unwrap());
    let mut public_keys = String::new();

    if matches!(test.as_str(), "release" | "settings") {
        state.config.release = Some(crate::config::ReleaseConfig {
            public_base_url: "https://updates.example.org".into(),
            build_app: crate::config::AppIdentity {
                id: 11,
                slug: "test-build".into(),
            },
            release_app: Some(crate::config::AppIdentity {
                id: 22,
                slug: "test-release".into(),
            }),
        });
        state.git = Some(crate::release::fixture::github().await.0);
        public_keys = release_tests::public(&release_tests::keys()).to_string();
    }

    let frontend = if vite {
        api(Arc::new(state))
    } else {
        routes(Arc::new(state)).unwrap()
    };
    let server = public
        .merge(frontend)
        .route(
            "/login/oauth/authorize",
            get(
                |axum::extract::Query(values): axum::extract::Query<
                    std::collections::HashMap<String, String>,
                >| async move {
                    Redirect::to(&format!(
                        "/control/callback?state={}&code={}",
                        values["state"], values["code_challenge"]
                    ))
                },
            ),
        )
        .route(
            "/login/oauth/access_token",
            post(|Form(input): Form<TokenRequest>| async move {
                use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};

                assert_eq!(
                    input.code,
                    URL_SAFE_NO_PAD.encode(crate::identity::digest(&input.code_verifier))
                );

                Json(json!({"access_token": "fixture-token", "token_type": "bearer"}))
            }),
        )
        .route(
            "/user",
            get(|| async { Json(json!({"login": "tester", "id": 71})) }),
        );

    tokio::spawn(async move { axum::serve(listener, server).await.unwrap() });

    let bin = env::current_exe()
        .unwrap()
        .ancestors()
        .find(|p| p.join("apiv3ctl").is_file())
        .unwrap()
        .join("apiv3ctl");

    assert!(matches!(
        test.as_str(),
        "release"
            | "control"
            | "security"
            | "mirrors"
            | "lobby"
            | "announcements"
            | "settings"
            | "access"
            | "versions"
            | "distribution"
            | "development"
    ));

    let run = tokio::task::spawn_blocking(move || {
        let mut command = std::process::Command::new("node");
        command.env_remove("APIV3_BROWSER_API");

        if vite {
            command.env("APIV3_BROWSER_API", format!("http://{addr}"));
        }

        command
            .arg(format!("console/tests/{test}.ts"))
            .current_dir("..")
            .env_remove("APIV3_CONFIG")
            .env("BASE_URL", &origin)
            .env("APIV3_PUBLIC_KEYS", public_keys)
            .env("APIV3CTL", bin)
            .env("APIV3_DATABASE_URL", test_db.as_str())
            .status()
            .unwrap()
    })
    .await
    .unwrap();

    assert!(run.success());
}

#[tokio::test]
#[ignore = "requires APIV3_TEST_DATABASE_URL"]
async fn announcement_role_changes_and_public_visibility() {
    let (app, db) = console(true).await;
    let token = cookie(&login(&app).await);
    let org = access::bootstrap_owner(&db, 71, "lab", "Lab")
        .await
        .unwrap();
    let conn = db.get().await.unwrap();

    let project: Uuid = conn
        .query_one(
            "INSERT INTO projects (organization_id, slug) VALUES ($1, 'client') RETURNING id",
            &[&org],
        )
        .await
        .unwrap()
        .get(0);

    let path = format!("/control/projects/{project}/content");
    let visible = || async {
        let req = Request::get("/v3/lab/client/announcements")
            .body(Body::empty())
            .unwrap();
        let res = app.clone().oneshot(req).await.unwrap();
        assert_eq!(res.status(), StatusCode::OK);

        body(res).await["items"].clone()
    };

    let create = json!({
        "kind": "create_announcement",
        "settings": {},
        "translation": {
            "locale": "en-US",
            "title": "Release notice",
            "body_markdown": "Read me",
            "reviewed": true
        }
    });

    let saved = body(request(&app, &path, &token, Some(&create.to_string()), 200).await).await;
    assert_eq!(visible().await, json!([]));

    let search = format!("/control/projects/{project}/announcements?search=NOTICE&state=draft");
    let list = body(request(&app, &search, &token, None, 200).await).await;
    assert_eq!(list["items"][0]["translated"], 1);
    assert_eq!(list["items"][0]["coverage"], 1);
    let body_match = format!("/control/projects/{project}/announcements?search=Read");
    let matches = body(request(&app, &body_match, &token, None, 200).await).await;
    assert_eq!(matches["items"][0]["id"], saved["id"]);
    let titles = format!("{body_match}&scope=titles");
    let filtered = body(request(&app, &titles, &token, None, 200).await).await;
    assert_eq!(filtered["items"], json!([]));
    assert_eq!(filtered["hasAny"], true);

    let article_update = json!({
        "kind": "save_announcement",
        "id": saved["id"],
        "revision": saved["revision"],
        "settings": {"pinned": true},
        "translation": {
            "locale": "en-US",
            "title": "Release notice",
            "body_markdown": "Revised",
            "reviewed": true
        }
    });

    let saved =
        body(request(&app, &path, &token, Some(&article_update.to_string()), 200).await).await;

    let metadata: Value = conn
        .query_one(
            "SELECT details FROM audit_events WHERE action = 'announcement.translation_updated'",
            &[],
        )
        .await
        .unwrap()
        .get(0);
    assert_eq!(
        metadata,
        json!({
            "projectId": project,
            "locale": "en-US",
            "reviewed": true
        })
    );

    let publish = json!({
        "kind": "publish",
        "id": saved["id"],
        "revision": saved["revision"]
    })
    .to_string();

    conn.execute(
        "UPDATE memberships SET role = 'editor' WHERE organization_id = $1",
        &[&org],
    )
    .await
    .unwrap();

    request(&app, &path, &token, Some(&publish), 403).await;
    assert_eq!(visible().await, json!([]));

    conn.execute(
        "UPDATE memberships SET role = 'maintainer' WHERE organization_id = $1",
        &[&org],
    )
    .await
    .unwrap();

    let result = body(request(&app, &path, &token, Some(&publish), 200).await).await;
    request(&app, &path, &token, Some(&publish), 409).await;
    assert_eq!(visible().await[0]["bodyMarkdown"], "Revised");
    assert_eq!(
        body(request(&app, &search, &token, None, 200).await).await["items"],
        json!([])
    );

    let archive = json!({
        "kind": "archive",
        "id": saved["id"],
        "revision": result["revision"]
    })
    .to_string();
    request(&app, &path, &token, Some(&archive), 200).await;

    assert_eq!(visible().await, json!([]));

    let count: i64 = conn
        .query_one(
            "SELECT count(*) FROM audit_events WHERE action LIKE 'announcement.%'",
            &[],
        )
        .await
        .unwrap()
        .get(0);
    assert_eq!(count, 5);
}

async fn mirror_fixture() -> (
    Router,
    Pool,
    String,
    Uuid,
    crate::storage::Store,
    crate::storage::Object,
    tempfile::TempDir,
) {
    use crate::storage::{Store, Upload};
    use sha2::{Digest, Sha256};

    let (app, db) = console(true).await;
    let token = cookie(&login(&app).await);
    let org = access::bootstrap_owner(&db, 71, "lab", "Lab")
        .await
        .unwrap();
    let mut conn = db.get().await.unwrap();

    let project = conn
        .query_one(
            "INSERT INTO projects (organization_id, slug) VALUES ($1, 'app') RETURNING id",
            &[&org],
        )
        .await
        .unwrap()
        .get(0);

    let root = tempfile::tempdir().unwrap();
    let cfg = Config {
        object_root: Some(root.path().to_path_buf()),
        ..Default::default()
    };
    let store = Store::new(&cfg).unwrap().unwrap();

    let file = Upload {
        project,
        plan: Uuid::new_v4(),
        reference: "mirror:first".into(),
        digest: hex::encode(Sha256::digest(b"test data")),
        bytes: 9,
    };

    let r = store
        .receive(&db, file, Body::from("test data"))
        .await
        .unwrap();

    let tx = conn.transaction().await.unwrap();
    r.commit(&tx).await.unwrap();
    tx.commit().await.unwrap();

    (app, db, token, project, store, r.object, root)
}

#[tokio::test]
#[ignore = "requires isolated transport servers, run node backend/interop/mirrors.ts"]
async fn mirror_transfers() {
    use crate::{jobs, mirrors, worker::Worker};

    let (app, db, token, project, _, object, root) = mirror_fixture().await;
    let mut cfg = Config {
        object_root: Some(root.path().to_path_buf()),
        ..Default::default()
    };
    cfg.worker.mirror_timeout_seconds = 15;

    let worker = Worker::new(db.clone(), cfg).unwrap();
    let path = format!("/control/projects/{project}/mirrors");
    let web = env::var("APIV3_TEST_HTTPS").unwrap();
    let pass = env::var("APIV3_TEST_MIRROR_PASSWORD").unwrap();

    for mode in ["http", "ftps", "sftp"] {
        let id = Uuid::new_v4();
        let folder = if mode == "http" { "external" } else { mode };
        let public = format!("https://mirror-fixture.test:{web}/{folder}");

        let mut settings = json!({
            "name": mode,
            "mode": mode,
            "publicUrl": public,
            "required": true,
            "enabled": true,
            "priority": 10,
            "group": "global"
        });

        if mode != "http" {
            let port = env::var(format!("APIV3_TEST_{}", mode.to_uppercase())).unwrap();
            settings["endpoint"] = json!(format!("{mode}://mirror-fixture.test:{port}/{folder}"));
            settings["username"] = json!("fixture");
            settings["password"] = json!(pass);

            if mode == "sftp" {
                settings["hostKey"] = json!(env::var("APIV3_TEST_FINGERPRINT").unwrap());
            }
        }

        let save = json!({
            "edit": {
                "kind": "save",
                "id": id,
                "settings": settings,
                "revision": 0
            }
        });

        request(&app, &path, &token, Some(&save.to_string()), 200).await;

        let probe = body(
            request(
                &app,
                &format!("{path}/probe"),
                &token,
                Some(&json!({"url": public}).to_string()),
                200,
            )
            .await,
        )
        .await;

        assert_eq!(probe["status"], 200);
        assert!(
            mirrors::available(&**db.get().await.unwrap(), &object)
                .await
                .is_err()
        );

        let sync = json!({
            "edit": {
                "kind": "sync",
                "id": id,
                "revision": 1
            }
        })
        .to_string();

        let submitted = body(request(&app, &path, &token, Some(&sync), 200).await).await;
        let again = body(request(&app, &path, &token, Some(&sync), 200).await).await;
        assert_eq!(submitted["jobs"], again["jobs"]);

        let task = jobs::claim(&db, &worker.config.worker, worker.id)
            .await
            .unwrap()
            .unwrap();
        worker.execute(task.clone()).await.unwrap();

        let data = jobs::snapshot(&**db.get().await.unwrap(), project, task.id)
            .await
            .unwrap();
        assert_eq!(data.state, jobs::JobState::Succeeded, "{mode}: {data:?}");

        assert!(
            mirrors::available(&**db.get().await.unwrap(), &object)
                .await
                .unwrap()
                .iter()
                .any(|r| r["id"] == id.to_string())
        );

        if mode != "http" {
            settings.as_object_mut().unwrap().remove("username");
            settings.as_object_mut().unwrap().remove("password");

            let edit = json!({
                "edit": {
                    "kind": "save",
                    "id": id,
                    "settings": settings,
                    "revision": 1
                }
            });

            request(&app, &path, &token, Some(&edit.to_string()), 200).await;
            settings["endpoint"] = json!(format!("{mode}://other.example.org/target"));

            let edit = json!({
                "edit": {
                    "kind": "save",
                    "id": id,
                    "settings": settings,
                    "revision": 2
                }
            });

            request(&app, &path, &token, Some(&edit.to_string()), 400).await;
        }
    }

    assert_eq!(
        mirrors::available(&**db.get().await.unwrap(), &object)
            .await
            .unwrap()
            .len(),
        3
    );

    let data = body(request(&app, &path, &token, None, 200).await).await;
    assert!(!data.to_string().contains(&pass));

    let logs: String = db
        .get()
        .await
        .unwrap()
        .query_one("SELECT json_agg(details)::text FROM audit_events", &[])
        .await
        .unwrap()
        .get(0);
    assert!(!logs.contains(&pass));
}

#[tokio::test]
#[ignore = "PostgreSQL"]
async fn job_stream_resume_quota_revocation_and_mirror_edits() {
    use crate::{jobs, mirrors};
    use futures_util::StreamExt;

    let (app, db, token, project, _, obj, _root) = mirror_fixture().await;
    let path = format!("/control/projects/{project}/mirrors");
    let id = Uuid::new_v4();

    let mut save = json!({
        "edit": {
            "kind": "save",
            "id": id,
            "settings": {
                "name": "External",
                "mode": "http",
                "group": "global",
                "publicUrl": "https://download.example.org",
                "priority": 100,
                "enabled": true,
                "required": false
            },
            "revision": 0
        }
    });

    request(&app, &path, &token, Some(&save.to_string()), 200).await;

    let sync = json!({
        "edit": {
            "kind": "sync",
            "id": id,
            "revision": 1
        }
    })
    .to_string();

    let submitted = body(request(&app, &path, &token, Some(&sync), 200).await).await;
    let job = submitted["jobs"][0].as_str().unwrap();
    let event = format!("/control/projects/{project}/jobs/{job}/events");

    let subscribe = || async {
        request(&app, &event, &token, None, 200)
            .await
            .into_body()
            .into_data_stream()
    };
    let mut streams = vec![];

    for _ in 0..8 {
        streams.push(subscribe().await);
    }

    request(&app, &event, &token, None, 429).await;
    let first = streams[0].next().await.unwrap().unwrap();
    assert!(std::str::from_utf8(&first).unwrap().contains("queued"));

    drop(streams);
    let lease = jobs::claim(&db, &Config::default().worker, Uuid::new_v4())
        .await
        .unwrap()
        .unwrap();

    lease
        .progress(&**db.get().await.unwrap(), 67)
        .await
        .unwrap();

    let mut live = subscribe().await;
    let data = live.next().await.unwrap().unwrap();
    assert!(
        std::str::from_utf8(&data)
            .unwrap()
            .contains("\"progress\":67")
    );

    save["edit"]["revision"] = json!(1);
    save["edit"]["settings"]["enabled"] = json!(false);
    request(&app, &path, &token, Some(&save.to_string()), 200).await;

    let terminal = live.next().await.unwrap().unwrap();
    assert!(
        std::str::from_utf8(&terminal)
            .unwrap()
            .contains("cancelled")
    );
    assert!(live.next().await.is_none());

    assert!(
        lease
            .finish(&**db.get().await.unwrap(), jobs::Outcome::Done)
            .await
            .is_err()
    );

    assert!(
        mirrors::available(&**db.get().await.unwrap(), &obj)
            .await
            .unwrap()
            .is_empty()
    );

    save["edit"]["revision"] = json!(2);
    save["edit"]["settings"]["enabled"] = json!(true);
    save["edit"]["settings"]["publicUrl"] = json!("https://another.example.org");
    request(&app, &path, &token, Some(&save.to_string()), 200).await;
    mirrors::maintain(&db, &Config::default().worker)
        .await
        .unwrap();

    let next = jobs::claim(&db, &Config::default().worker, Uuid::new_v4())
        .await
        .unwrap()
        .unwrap();
    assert_ne!(lease.id, next.id);

    let url = format!("/control/projects/{project}/jobs/{}/events", next.id);
    let mut active = request(&app, &url, &token, None, 200)
        .await
        .into_body()
        .into_data_stream();
    active.next().await.unwrap().unwrap();

    db.get()
        .await
        .unwrap()
        .execute("DELETE FROM sessions", &[])
        .await
        .unwrap();

    next.progress(&**db.get().await.unwrap(), 89).await.unwrap();
    assert!(active.next().await.is_none());
}

#[tokio::test]
#[ignore = "requires isolated transport servers, run node backend/interop/mirrors.ts"]
async fn mirror_transfers_restart() {
    use crate::{jobs, worker::Worker};
    use tokio::time::{Duration, sleep, timeout};

    let config = |path| Config {
        object_root: Some(path),
        worker: crate::config::WorkerConfig {
            lease_seconds: 6,
            mirror_timeout_seconds: 30,
            ..Default::default()
        },
        ..Default::default()
    };

    if let Ok(schema) = env::var("APIV3_TEST_CHILD_SCHEMA") {
        assert!(schema.starts_with("auth_"));

        let url = env::var("APIV3_TEST_DATABASE_URL").unwrap();
        assert!(
            url.parse::<tokio_postgres::Config>()
                .unwrap()
                .get_dbname()
                .unwrap()
                .ends_with("_test")
        );

        let pool = crate::db::pool(&url, 4, Some(&schema)).unwrap();
        let cfg = config(env::var_os("APIV3_TEST_CHILD_ROOT").unwrap().into());

        Worker::new(pool, cfg)
            .unwrap()
            .run(std::future::pending())
            .await
            .unwrap();

        return;
    }

    let (app, db, token, project, _, _, root) = mirror_fixture().await;
    let id = Uuid::new_v4();
    let path = format!("/control/projects/{project}/mirrors");
    let public = format!(
        "https://mirror-fixture.test:{}/delayed",
        env::var("APIV3_TEST_HTTPS").unwrap()
    );

    let save = json!({
        "edit": {
            "kind": "save",
            "id": id,
            "settings": {
                "name": "Delayed",
                "mode": "http",
                "group": "global",
                "publicUrl": public,
                "priority": 100,
                "enabled": true,
                "required": false
            },
            "revision": 0
        }
    });

    request(&app, &path, &token, Some(&save.to_string()), 200).await;

    let sync = json!({
        "edit": {
            "kind": "sync",
            "id": id,
            "revision": 1
        }
    })
    .to_string();

    let submitted = body(request(&app, &path, &token, Some(&sync), 200).await).await;
    let job = submitted["jobs"][0].as_str().unwrap().parse().unwrap();
    let conn = db.get().await.unwrap();

    let schema: String = conn
        .query_one("SELECT current_schema()::text", &[])
        .await
        .unwrap()
        .get(0);

    let mut process = tokio::process::Command::new(env::current_exe().unwrap())
        .args([
            "--exact",
            "console::tests::mirror_transfers_restart",
            "--ignored",
        ])
        .env("APIV3_TEST_CHILD_SCHEMA", schema)
        .env("APIV3_TEST_CHILD_ROOT", root.path())
        .kill_on_drop(true)
        .spawn()
        .unwrap();

    timeout(Duration::from_secs(10), async {
        loop {
            if jobs::snapshot(&**conn, project, job)
                .await
                .unwrap()
                .progress
                == 10
            {
                break;
            }
            sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .unwrap();

    sleep(Duration::from_millis(500)).await;
    process.kill().await.unwrap();
    let worker = Worker::new(db.clone(), config(root.path().into())).unwrap();

    assert!(
        jobs::claim(&db, &worker.config.worker, worker.id)
            .await
            .unwrap()
            .is_none()
    );

    timeout(
        Duration::from_secs(20),
        worker.run(async {
            loop {
                let data = jobs::snapshot(&**conn, project, job).await.unwrap();
                if data.state == jobs::JobState::Succeeded {
                    assert_eq!(data.history[1].error.as_deref(), Some("LEASE_EXPIRED"));
                    assert_eq!(data.generation, 2);
                    break;
                }

                sleep(Duration::from_millis(200)).await;
            }
        }),
    )
    .await
    .unwrap()
    .unwrap();
}
