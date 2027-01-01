mod github;
mod keys;
mod seed;

use super::{ApiError, App, Config, ConsoleConfig, Control, Github, routes};
use crate::config::{AppIdentity, ReleaseConfig};
use axum::{
    Router,
    extract::{Query, Request, State},
    http::{StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Redirect, Response},
    routing::get,
};
use std::{collections::HashMap, convert::Infallible, env, sync::Arc};
use tokio::net::UnixListener;
use tower::{Layer, Service, ServiceExt};
use uuid::Uuid;

const ORIGIN: &str = "http://localhost:3468";
pub const SOCKET: &str = "/bridge/preview.sock";

#[derive(Clone)]
struct Demo {
    control: App,
    projects: Arc<seed::Projects>,
}

#[derive(Clone)]
struct SetupGuide {
    prefix: Arc<str>,
    api: Router,
}

async fn preview(
    State(d): State<Demo>,
    Query(flags): Query<HashMap<String, String>>,
) -> Result<Response, ApiError> {
    let p = d.projects;
    let mut db = d.control.db.get().await?;
    let tx = db.transaction().await?;

    let token = d
        .control
        .sessions
        .issue(&tx, p.actor, "local-preview", Some("Preview"))
        .await?;

    tx.execute("DELETE FROM sessions WHERE expires_at < now()", &[])
        .await?;

    tx.commit().await?;

    let base = format!("/admin/organizations/{}/projects", p.org);
    let setting = |id| format!("{base}/{id}/settings/repository");
    let enabled = |key: &str| flags.get(key).is_some_and(|v| v == "1");

    let path = if enabled("guide") {
        setting(p.guide)
    } else if enabled("linked") {
        setting(p.main)
    } else if enabled("github") {
        setting(p.toolkit)
    } else {
        format!("{base}/{}", p.main)
    };

    let mut result = Redirect::to(&path).into_response();
    result.headers_mut().insert(
        header::SET_COOKIE,
        d.control.cookie("session", &token, 43200),
    );

    result
        .headers_mut()
        .insert(header::CACHE_CONTROL, "no-store".parse().unwrap());

    Ok(result)
}

fn preview_service(
    app: Router,
    project: Uuid,
    api: Router,
) -> impl Service<Request, Response = Response, Error = Infallible, Future: Send> + Clone + Send + Sync
{
    let guide = SetupGuide {
        prefix: format!("/control/projects/{project}/").into(),
        api,
    };

    // Choose the router before Axum extracts the project ID from the request.
    middleware::from_fn_with_state(guide, local).layer(app)
}

async fn local(State(guide): State<SetupGuide>, request: Request, next: Next) -> Response {
    let path = request.uri().path();
    match request
        .headers()
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
    {
        Some("127.0.0.1:3468") => {
            return Redirect::to(&format!(
                "{ORIGIN}{}",
                request.uri().path_and_query().map_or("/", |v| v.as_str())
            ))
            .into_response();
        }
        Some("localhost:3468") => {}
        _ => return StatusCode::BAD_REQUEST.into_response(),
    }

    if matches!(
        path,
        "/" | "/login" | "/control/login" | "/control/callback"
    ) {
        return Redirect::to("/preview").into_response();
    }

    if path.starts_with(guide.prefix.as_ref()) {
        return guide.api.oneshot(request).await.unwrap();
    }

    next.run(request).await
}

async fn heartbeat(db: &deadpool_postgres::Pool) -> anyhow::Result<()> {
    db.get()
        .await?
        .execute(
            "INSERT INTO lobby_observations (service_id, observed_at, status)
             SELECT s.id, now(), 'operational' FROM lobby_services s
             JOIN projects p ON s.project_id = p.id
             JOIN organizations o ON p.organization_id = o.id
             WHERE p.slug = 'pcl-ce'
               AND o.slug = 'pcl-lab'
               AND s.slug IN ('auth', 'lobby')
               AND NOT s.maintenance
             ON CONFLICT (service_id) DO UPDATE SET observed_at = now(), status = EXCLUDED.status",
            &[],
        )
        .await?;

    Ok(())
}

fn database() -> anyhow::Result<deadpool_postgres::Pool> {
    let password = env::var("DEMO_DATABASE_PASSWORD")?;
    anyhow::ensure!(
        password.len() == 64 && password.bytes().all(|b| b.is_ascii_hexdigit()),
        "Invalid demo database password"
    );

    let url = format!("postgres://demo:{password}@127.0.0.1:5432/better_demo");
    crate::db::pool(&url, 10, None)
}

pub async fn enroll() -> anyhow::Result<String> {
    let db = database()?;
    crate::db::require_current(&db).await?;
    Ok(crate::passkeys::issue_enrollment(&db, 71, false).await?)
}

pub async fn start() -> anyhow::Result<()> {
    let db = database()?;
    crate::db::migrate(&db).await?;

    let (origin, git) = github::serve().await?;
    let github = Github::for_test(origin)?;
    let projects = Arc::new(seed::initialize(&db, &git).await?);
    heartbeat(&db).await?;

    let redis = redis::Client::open("redis://127.0.0.1:6379")?;
    let mut key = [0; 32];
    openssl::rand::rand_bytes(&mut key)?;

    let state = || -> anyhow::Result<Control> {
        let options = ConsoleConfig {
            origin: ORIGIN.into(),
            assets: "/console".into(),
            allowed_github_ids: vec![71],
            require_all_rules: false,
            require_passkey: false,
            sudo_timeout_minutes: crate::config::default_sudo_timeout(),
        };

        let mut c = Control::new(
            db.clone(),
            Config::default(),
            options,
            github.clone(),
            key,
            Some(redis.clone()),
        )?;

        c.cookie_prefix = "apiv3-preview";
        Ok(c)
    };

    let guide = super::api(Arc::new(state()?));
    let mut control = state()?;
    control.git = Some(git);
    control.config.release = Some(ReleaseConfig {
        public_base_url: "https://updates.example.invalid".into(),
        build_app: AppIdentity {
            id: 11,
            slug: "test-build".into(),
        },
        release_app: Some(AppIdentity {
            id: 22,
            slug: "test-release".into(),
        }),
    });

    let demo = Demo {
        control: Arc::new(control),
        projects,
    };

    let previews = Router::new()
        .route("/preview", get(preview))
        .route("/v3/openapi.json", get(crate::openapi::public))
        .route(
            "/v3/{*path}",
            get(|| async {
                (
                    StatusCode::NOT_FOUND,
                    "Preview only. Downloads are disabled.",
                )
            }),
        )
        .with_state(demo.clone());

    let app = routes(demo.control)?.merge(previews);
    let service = preview_service(app, demo.projects.guide, guide);

    tokio::spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(300)).await;
            if let Err(err) = heartbeat(&db).await {
                eprintln!("Preview heartbeat: {err}")
            }
        }
    });

    let listener = UnixListener::bind(SOCKET)?;
    axum::serve(listener, axum::ServiceExt::into_make_service(service)).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::publication::trust;
    use axum::{
        body::{Body, to_bytes},
        extract::Path,
    };

    #[tokio::test]
    #[ignore = "requires a disposable PostgreSQL database"]
    async fn preview_links_to_each_configured_channel_and_recent_release() -> anyhow::Result<()> {
        use crate::console::tests::{body, console_with, cookie, login, request};

        let (_, git) = github::serve().await?;
        let (app, db) = console_with(true, Some(git.clone())).await;
        let demo = seed::initialize(&db, &git).await?;
        let session = cookie(&login(&app).await);
        let base = format!("/control/projects/{}", demo.main);
        let overview = body(request(&app, &base, &session, None, 200).await).await;
        let settings = body(
            request(
                &app,
                &format!("{base}/release-settings"),
                &session,
                None,
                200,
            )
            .await,
        )
        .await;
        let channels = settings["channels"].as_array().unwrap();

        assert!(overview["connected"].as_bool().unwrap());
        assert!(!overview["directPlatforms"].as_array().unwrap().is_empty());
        assert!(!channels.is_empty());

        for channel in overview["channels"].as_array().unwrap() {
            assert!(channels.iter().any(|c| c["id"] == channel["id"]));
        }

        let recent = overview["releases"].as_array().unwrap();
        assert!(!recent.is_empty());

        for release in recent {
            let id = release["id"].as_str().unwrap();
            if release.get("state").is_some() {
                let path = format!("{base}/plans/{id}");
                let page = body(request(&app, &path, &session, None, 200).await).await;
                assert_eq!(page["plan"]["version"], release["version"]);
                assert_eq!(page["plan"]["state"], release["state"]);
            } else {
                let path = format!("{base}/drafts/{id}");
                let draft = body(request(&app, &path, &session, None, 200).await).await;
                assert_eq!(draft["version"], release["version"]);
            }
        }

        Ok(())
    }

    #[tokio::test]
    async fn project_settings_use_the_setup_guide_only_for_the_unconfigured_project() {
        let settings = |name: &'static str| {
            Router::new().route(
                "/control/projects/{id}/settings",
                get(move |Path(id): Path<Uuid>| async move { format!("{name}:{id}") }),
            )
        };

        let guide = Uuid::new_v4();
        let app = preview_service(settings("linked"), guide, settings("guide"));

        for (project, expected) in [(guide, "guide"), (Uuid::new_v4(), "linked")] {
            let request = Request::get(format!("/control/projects/{project}/settings"))
                .header(header::HOST, "localhost:3468")
                .body(Body::empty())
                .unwrap();

            let response = app.clone().oneshot(request).await.unwrap();
            assert_eq!(response.status(), StatusCode::OK);

            let body = to_bytes(response.into_body(), 128).await.unwrap();
            assert_eq!(body, format!("{expected}:{project}"));
        }
    }

    #[tokio::test]
    #[ignore = "requires a disposable PostgreSQL database"]
    async fn preview_reopens_existing_data_with_a_working_channel_policy() -> anyhow::Result<()> {
        let (_, db) = super::super::tests::console(true).await;
        let (_, git) = github::serve().await?;
        let demo = seed::initialize(&db, &git).await?;
        let conn = db.get().await?;

        let stable = conn.query_one(
            "UPDATE channels SET name='Example' WHERE project_id=$1 AND slug='stable' RETURNING id",
            &[&demo.main]
        ).await?.get::<_, uuid::Uuid>(0);

        let resumed = seed::initialize(&db, &git).await?;
        assert_eq!(resumed.main, demo.main);

        let row = conn.query_one(
            "SELECT c.name, h.release_id FROM channels c JOIN channel_heads h ON c.id=h.channel_id
             WHERE c.id=$1",
            &[&stable],
        ).await?;
        assert_eq!(row.get::<_, &str>(0), "Example");

        let policies = trust::policies(&**conn, demo.main).await?;
        let policy = policies.iter().find(|p| p.channel_id == stable).unwrap();
        let bytes = conn
            .query_one(
                "SELECT envelope FROM channel_heads WHERE channel_id=$1",
                &[&stable],
            )
            .await?
            .get::<_, Vec<u8>>(0);
        let envelope = serde_json::from_slice(&bytes)?;
        let head = crate::publication::wire::Head::verify(&envelope, policy)?;
        assert_eq!(head.release_id, row.get::<_, uuid::Uuid>(1));

        Ok(())
    }
}
