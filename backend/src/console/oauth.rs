use super::{App, Control};
use crate::{
    access,
    http::ApiError,
    identity::{Session, digest, random, unauthenticated},
};
use axum::{
    Form,
    extract::{Query, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Redirect, Response},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use secrecy::{ExposeSecret, SecretString};
use serde::Deserialize;
use uuid::Uuid;

#[derive(Deserialize, schemars::JsonSchema)]
pub(super) struct Destination {
    destination: Option<String>,
}

#[derive(Deserialize)]
pub(super) struct Callback {
    state: Option<String>,
    code: Option<String>,
    iss: Option<String>,
    error: Option<String>,
}

impl Control {
    fn cookie_name(&self, purpose: &str) -> String {
        let secure = if self.secure { "__Host-" } else { "" };
        format!("{secure}{}-{purpose}", self.cookie_prefix)
    }

    pub(super) fn cookie(&self, purpose: &str, value: &str, life: u32) -> HeaderValue {
        let secure = if self.secure { "; Secure" } else { "" };

        format!(
            "{}={value}; Path=/; Max-Age={life}; HttpOnly; SameSite=Lax{secure}",
            self.cookie_name(purpose)
        )
        .parse()
        .unwrap()
    }

    fn cookie_value<'a>(&self, headers: &'a HeaderMap, purpose: &str) -> Option<&'a str> {
        let name = self.cookie_name(purpose);

        let mut values = headers
            .get_all(header::COOKIE)
            .iter()
            .filter_map(|v| v.to_str().ok())
            .flat_map(|s| s.split(';'))
            .filter_map(|s| s.trim().split_once('='))
            .filter_map(|(k, v)| (k == name).then_some(v));
        let value = values.next()?;

        (values.next().is_none() && value.len() == 43).then_some(value)
    }

    pub(super) async fn authenticate(
        &self,
        headers: &HeaderMap,
        renew: bool,
    ) -> Result<Session, ApiError> {
        let cookie = self
            .cookie_value(headers, "session")
            .ok_or_else(unauthenticated)?;
        self.sessions.resolve(&self.db, cookie, renew).await
    }

    pub(super) async fn refresh(&self, session: &Session) -> Result<(), ApiError> {
        let db = self.db.get().await?;
        let pending = access::due_for_refresh(&db, session.identity_id).await?;
        drop(db);

        if pending.is_empty() {
            return Ok(());
        }

        let token = self.sessions.grant(&self.db, session).await?;

        let profile = match self.github.profile(token.expose_secret()).await {
            Ok(p) if p.id == session.github_id => p,
            Ok(_) => {
                crate::identity::logout(&self.db, session).await?;
                return Err(unauthenticated());
            }
            Err(_) => return self.refresh_failed(session).await,
        };

        let targets = pending.iter().flat_map(|p| p.targets()).collect::<Vec<_>>();

        let Ok(facts) = self
            .github
            .memberships(token.expose_secret(), &targets)
            .await
        else {
            return self.refresh_failed(session).await;
        };

        for snap in pending {
            let mut db = self.db.get().await?;
            let tx = db.transaction().await?;

            match access::apply(&tx, &snap, profile.id, &facts, false, false).await {
                Ok(_) => {}
                Err(e) if e.code() == "ACCESS_RULES_CHANGED" => continue,
                Err(e) => return Err(e),
            }

            tx.commit().await?;
        }

        Ok(())
    }

    async fn refresh_failed(&self, session: &Session) -> Result<(), ApiError> {
        let mut db = self.db.get().await?;
        let tx = db.transaction().await?;
        access::refresh_failed(&tx, session).await?;
        tx.commit().await?;
        Ok(())
    }

    async fn finish(
        &self,
        headers: &HeaderMap,
        query: Callback,
    ) -> Result<(String, String), ApiError> {
        let invalid = || ApiError::new(400, "state_mismatch", "登录请求无效或已过期");
        let state = query.state.filter(|s| s.len() == 43).ok_or_else(invalid)?;
        let browser = self.cookie_value(headers, "login").ok_or_else(invalid)?;

        let row = self
            .db
            .get()
            .await?
            .query_opt(
                "DELETE FROM oauth_pending
                 WHERE state_digest = $1 AND browser_digest = $2 AND expires_at > now()
                 RETURNING verifier, destination",
                &[&digest(&state), &digest(browser)],
            )
            .await?
            .ok_or_else(invalid)?;

        if query.error.is_some() {
            return Err(ApiError::new(403, "access_denied", "未授权登录"));
        }

        if query
            .iss
            .as_deref()
            .is_some_and(|s| s != "https://github.com/login/oauth")
        {
            return Err(invalid());
        }

        let code = query
            .code
            .filter(|c| !c.is_empty() && c.len() <= 1024)
            .ok_or_else(invalid)?;

        let token = SecretString::from(
            self.github
                .exchange(&code, row.try_get("verifier")?)
                .await?,
        );
        let profile = self.github.profile(token.expose_secret()).await?;

        let identity_id: Uuid =
            self.db
                .get()
                .await?
                .query_one(
                    "INSERT INTO identities (github_id, login, display_name, email, avatar)
                     VALUES ($1, $2, $3, $4, $5)
                     ON CONFLICT (github_id) DO UPDATE
                     SET login = excluded.login, display_name = excluded.display_name,
                         email = excluded.email, avatar = excluded.avatar
                     RETURNING id",
                    &[
                        &profile.id,
                        &profile.login,
                        &profile.name,
                        &profile.email,
                        &profile.avatar_url.as_deref().filter(|url| {
                            url.starts_with("https://avatars.githubusercontent.com/")
                        }),
                    ],
                )
                .await?
                .try_get(0)?;

        let db = self.db.get().await?;
        let snapshot = access::snapshot(&db, identity_id, None).await?;
        drop(db);
        let allowlisted = self.options.allowed_github_ids.contains(&profile.id);

        let active = self
            .github
            .lookup(
                token.expose_secret(),
                &snapshot.targets(),
                crate::github::Lookup::Login { allowlisted },
            )
            .await?;

        let mut db = self.db.get().await?;
        let tx = db.transaction().await?;

        if !access::apply(
            &tx,
            &snapshot,
            profile.id,
            &active,
            allowlisted,
            self.options.require_all_rules,
        )
        .await?
        {
            tx.execute(
                "INSERT INTO audit_events (actor_id, action) VALUES ($1, 'auth.login_denied')",
                &[&identity_id],
            )
            .await?;

            tx.commit().await?;

            return Err(ApiError::new(
                403,
                "LOGIN_NOT_ELIGIBLE",
                "此账号没有登录权限",
            ));
        }

        let session = self
            .sessions
            .issue(
                &tx,
                identity_id,
                token.expose_secret(),
                headers
                    .get(header::USER_AGENT)
                    .and_then(|v| v.to_str().ok())
                    .filter(|s| s.len() <= 512),
            )
            .await?;

        tx.commit().await?;

        Ok((session, row.try_get("destination")?))
    }
}

fn destination(path: Option<String>) -> String {
    path.filter(|url| {
        let path = url.split('?').next().unwrap_or_default();
        (path == "/admin" || path.starts_with("/admin/"))
            && url.len() <= 2048
            && url.bytes().all(|c| c.is_ascii_graphic() && c != b'\\')
            && !path.split('/').any(|part| matches!(part, ".." | "."))
    })
    .unwrap_or_else(|| "/admin".to_owned())
}

pub(super) async fn login(
    State(c): State<App>,
    Form(data): Form<Destination>,
) -> Result<Response, ApiError> {
    let state = random()?;
    let verifier = random()?;
    let nonce = random()?;
    let challenge = URL_SAFE_NO_PAD.encode(digest(&verifier));
    let endpoint = c.github.authorize(&state, &challenge);

    let conn = c.db.get().await?;

    conn.execute("DELETE FROM oauth_pending WHERE expires_at <= now()", &[])
        .await?;

    conn.execute(
        "INSERT INTO oauth_pending (state_digest, browser_digest, verifier, destination)
         VALUES ($1, $2, $3, $4)",
        &[
            &digest(&state),
            &digest(&nonce),
            &verifier,
            &destination(data.destination),
        ],
    )
    .await?;

    Ok((
        [(header::SET_COOKIE, c.cookie("login", &nonce, 600))],
        Redirect::to(endpoint.as_str()),
    )
        .into_response())
}

pub(super) async fn callback(
    State(c): State<App>,
    headers: HeaderMap,
    Query(data): Query<Callback>,
) -> Response {
    let mut response = match c.finish(&headers, data).await {
        Ok((token, url)) => (
            [(header::SET_COOKIE, c.cookie("session", &token, 43200))],
            Redirect::to(&url),
        )
            .into_response(),
        Err(e) => Redirect::to(&format!("/login?error={}", e.code())).into_response(),
    };

    response
        .headers_mut()
        .append(header::SET_COOKIE, c.cookie("login", "", 0));

    response
}

pub(super) async fn logout(State(c): State<App>, headers: HeaderMap) -> Result<Response, ApiError> {
    if let Ok(session) = c.authenticate(&headers, false).await {
        crate::identity::logout(&c.db, &session).await?;
    }

    Ok((
        StatusCode::NO_CONTENT,
        [(header::SET_COOKIE, c.cookie("session", "", 0))],
    )
        .into_response())
}
