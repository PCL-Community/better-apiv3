mod actions;
mod channel;
mod content;
#[cfg(feature = "demo")]
pub mod demo;
mod distribution;
mod distribution_lists;
mod jobs;
mod listing;
mod mirrors;
mod oauth;
mod organization;
mod overview;
mod pages;
mod projects;
mod release_detail;
mod release_list;
mod release_settings;
#[cfg(test)]
mod release_tests;
mod releases;
mod schema;
pub use schema::export as export_schema;
mod security;
mod settings;

use crate::{
    access,
    config::{Config, ConsoleConfig},
    github::Github,
    http::{ApiError, request_id},
    identity::{Session, Sessions},
    limits::{self, Limits},
    passkeys::Passkeys,
};
use anyhow::Context;
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Extension, Request, State},
    http::{HeaderValue, Method, header},
    middleware::{self, Next},
    response::{Redirect, Response},
    routing::{get, post},
};
use deadpool_postgres::Pool;
use serde::Serialize;
use serde_json::Value;
use std::{env, sync::Arc};
use tokio::sync::Semaphore;
use tower_http::services::{ServeDir, ServeFile};
use uuid::Uuid;

type App = Arc<Control>;
type Reply<T = Value> = Result<Json<T>, ApiError>;

struct Control {
    db: Pool,
    github: Github,
    git: Option<Arc<crate::release::github::Git>>,
    options: ConsoleConfig,
    config: Config,
    origin: String,
    secure: bool,
    cookie_prefix: &'static str,
    sessions: Sessions,
    passkeys: Passkeys,
    login: Limits,
    writes: Limits,
    emergency: Semaphore,
    callbacks: Semaphore,
    handlers: Semaphore,
    streams: Arc<jobs::Streams>,
}

impl Control {
    fn new(
        db: Pool,
        config: Config,
        options: ConsoleConfig,
        github: Github,
        key: [u8; 32],
        redis: Option<redis::Client>,
    ) -> anyhow::Result<Self> {
        let url = options.origin()?;
        let passkeys = Passkeys::new(&url, options.require_passkey)?
            .with_sudo_timeout(options.sudo_timeout_minutes);

        Ok(Self {
            db,
            github,
            git: config
                .release
                .as_ref()
                .map(crate::release::github::Git::web)
                .transpose()?,
            options,
            origin: url.origin().ascii_serialization(),
            cookie_prefix: "apiv3",
            secure: url.scheme() == "https",
            sessions: Sessions::new(key),
            passkeys,
            login: Limits::new(&config, redis.clone()),
            writes: Limits::new(&config, redis),
            emergency: Semaphore::new(8),
            callbacks: Semaphore::new(16),
            handlers: Semaphore::new(64),
            streams: Arc::default(),
            config,
        })
    }
}

#[derive(Clone, Copy)]
pub enum Frontend {
    Bundled,
    Vite,
}

pub(crate) fn mount(
    public: Router,
    config: &Config,
    url: &str,
    redis: Option<redis::Client>,
    frontend: Frontend,
) -> anyhow::Result<Router> {
    let Some(options) = config.console.clone() else {
        return Ok(public);
    };

    let callback = options.origin()?.join("control/callback")?;
    let github = Github::new(
        env::var("APIV3_GITHUB_ID")
            .context("Set APIV3_GITHUB_ID to the console OAuth App client ID")?,
        env::var("APIV3_GITHUB_SECRET")
            .context("Set APIV3_GITHUB_SECRET to the console OAuth App client secret")?,
        callback,
    )?;
    let session_key = env::var("APIV3_SESSION_KEY")
        .context("Set APIV3_SESSION_KEY to 64 hex digits generated with openssl rand -hex 32")?;
    let session_key =
        hex::decode(session_key).context("APIV3_SESSION_KEY must contain 64 hex digits")?;

    let db = crate::db::pool(url, config.pool_size.min(12), None)?;
    let state = Control::new(
        db,
        config.clone(),
        options,
        github,
        session_key
            .try_into()
            .map_err(|_| anyhow::anyhow!("Expected a 32-byte APIV3_SESSION_KEY"))?,
        redis,
    )?;

    let control = Arc::new(state);
    let console = match frontend {
        Frontend::Bundled => routes(control)?,
        Frontend::Vite => api(control),
    };

    Ok(public.merge(console))
}

fn routes(c: App) -> anyhow::Result<Router> {
    let pages = pages::router(&c)?;

    Ok(api(c).merge(pages))
}

fn api(c: App) -> Router {
    Router::new()
        .route("/control/openapi.json", get(schema::document))
        .route("/control/login", post(oauth::login))
        .route("/control/callback", get(oauth::callback))
        .route("/control/logout", post(oauth::logout))
        .route("/control/me", get(me))
        .merge(projects::routes())
        .merge(organization::routes())
        .merge(settings::routes())
        .merge(content::routes())
        .merge(jobs::routes())
        .merge(mirrors::routes())
        .merge(releases::routes())
        .merge(distribution::routes())
        .merge(security::routes())
        .layer(DefaultBodyLimit::max(1024 * 1024))
        .layer(middleware::from_fn_with_state(c.clone(), guard))
        .with_state(c)
}

async fn guard(State(c): State<App>, req: Request, next: Next) -> Response {
    let id = request_id(req.headers());
    let path = req.uri().path().to_owned();

    let mut res = match admitted(&c, req, next).await {
        Ok(mut res) => {
            if let Some(e) = res.extensions_mut().remove::<ApiError>() {
                e.render(&id, &path)
            } else if res.status().is_client_error() {
                ApiError::new(res.status().as_u16(), "VALIDATION_ERROR", "请求参数不合法")
                    .render(&id, &path)
            } else {
                res
            }
        }
        Err(e) => e.render(&id, &path),
    };

    let h = res.headers_mut();
    h.insert("x-request-id", id.parse().unwrap());
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));

    h.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );

    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    res
}

async fn admitted(c: &Control, mut req: Request, next: Next) -> Result<Response, ApiError> {
    let write = !matches!(*req.method(), Method::GET | Method::HEAD);
    if write {
        let headers = req.headers();
        if !match headers.get(header::ORIGIN) {
            Some(origin) => origin == c.origin.as_str(),
            None => headers
                .get("sec-fetch-site")
                .is_some_and(|v| v == "same-origin"),
        } {
            return Err(ApiError::new(
                403,
                "CSRF_ORIGIN_REJECTED",
                "请求来源不受信任",
            ));
        }
    }

    let path = req.uri().path();
    let signing_in = matches!(path, "/control/login" | "/control/callback");
    let emergency = matches!(path, "/control/logout" | "/control/security/revoke")
        || path.ends_with("/access")
        || path.ends_with("/sudo/end");

    let semaphore = if signing_in {
        &c.callbacks
    } else if emergency {
        &c.emergency
    } else {
        &c.handlers
    };

    let _permit = semaphore.try_acquire().map_err(|_| limits::busy())?;
    if signing_in {
        let peer = limits::peer(&req, &c.config);
        let (count, retry) = c
            .login
            .count(peer, &format!("{}:login", c.config.namespace))
            .await;

        if count > 40 {
            return Err(rate(retry));
        }
    } else if path != "/control/logout" {
        let checking_sudo = !write && path.ends_with("/sudo");
        let session = c.authenticate(req.headers(), !checking_sudo).await?;

        if write {
            let (count, retry) = c
                .writes
                .consume(
                    &format!("{}:admin", c.config.namespace),
                    &session.identity_id.to_string(),
                )
                .await;

            if count > 120 {
                return Err(rate(retry));
            }
        }

        if !path.starts_with("/control/security") && !path.ends_with("/sudo/end") {
            c.refresh(&session).await?;
        }

        req.extensions_mut().insert(session);
    }

    Ok(next.run(req).await)
}

fn rate(retry: u64) -> ApiError {
    ApiError::new(429, "RATE_LIMITED", "请求过于频繁，请稍后重试").retry(retry)
}

#[derive(Serialize, schemars::JsonSchema)]
struct User {
    id: Uuid,
    name: String,
    email: String,
    image: Option<String>,
    github_id: i64,
    login: String,
}

#[derive(Serialize, schemars::JsonSchema)]
struct Account {
    #[serde(rename = "sessionId")]
    session_id: Uuid,
    user: User,
    organizations: Vec<access::Organization>,
    #[serde(rename = "publicBase")]
    public_base: String,
}

async fn me(State(c): State<App>, Extension(session): Extension<Session>) -> Reply<Account> {
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    crate::identity::lock_session(&tx, &session).await?;

    let organizations = access::list(tx.client(), session.identity_id).await?;

    let row = tx
        .query_one(
            "SELECT id, coalesce(nullif(display_name, ''), login),
                    coalesce(nullif(email, ''), '@' || login), avatar, github_id, login
             FROM identities
             WHERE id = $1",
            &[&session.identity_id],
        )
        .await?;

    let user = User {
        id: row.try_get(0)?,
        name: row.try_get(1)?,
        email: row.try_get(2)?,
        image: row.try_get(3)?,
        github_id: row.try_get(4)?,
        login: row.try_get(5)?,
    };

    tx.commit().await?;

    let public_base = c
        .config
        .release
        .as_ref()
        .map(|r| r.public_base_url.as_str())
        .unwrap_or(&c.origin)
        .to_owned();

    Ok(Json(Account {
        session_id: session.id,
        user,
        organizations,
        public_base,
    }))
}

#[cfg(test)]
mod tests;
