use crate::{access::Target, http::ApiError};
use reqwest::{Client, RequestBuilder, StatusCode, header};
use secrecy::{ExposeSecret, SecretString};
use serde::{Deserialize, de::DeserializeOwned};
use std::{collections::HashSet, sync::Arc, time::Duration};
use tokio::{sync::Semaphore, time::timeout};
use url::Url;

const TIMEOUT: Duration = Duration::from_secs(8);
const PAGE_LIMIT: usize = 32;

#[derive(Clone)]
pub struct Github {
    client: Client,
    client_id: String,
    client_secret: SecretString,
    callback: Url,
    oauth: Url,
    api: Url,
    requests: Arc<Semaphore>,
}

#[derive(Debug, Deserialize)]
pub struct Profile {
    pub id: i64,
    pub login: String,
    pub name: Option<String>,
    pub email: Option<String>,
    pub avatar_url: Option<String>,
}

pub type Memberships = Vec<Target>;

#[derive(Clone, Copy)]
pub enum Lookup {
    Refresh,
    Login { allowlisted: bool },
}

impl Lookup {
    fn resolve(self, result: Result<Memberships, ApiError>) -> Result<Memberships, ApiError> {
        match (self, result) {
            (Self::Login { allowlisted }, Err(error))
                if error.status() != StatusCode::UNAUTHORIZED
                    && (allowlisted || error.status() == StatusCode::FORBIDDEN) =>
            {
                Ok(Vec::new())
            }
            (_, result) => result,
        }
    }
}

#[derive(Deserialize)]
struct Grant {
    access_token: Option<String>,
    token_type: Option<String>,
    error: Option<String>,
}

#[derive(Deserialize)]
struct Organization {
    login: String,
}

#[derive(Deserialize)]
struct OrgMembership {
    state: String,
    organization: Organization,
}

#[derive(Deserialize)]
struct Team {
    slug: String,
    organization: Organization,
}

fn unavailable() -> ApiError {
    ApiError::new(503, "GITHUB_UNAVAILABLE", "无法连接 GitHub，请稍后重试")
}

fn invalid_response() -> ApiError {
    ApiError::new(502, "GITHUB_RESPONSE_INVALID", "GitHub 返回了无效的响应")
}

fn invalid_token() -> ApiError {
    ApiError::new(401, "GITHUB_TOKEN_INVALID", "GitHub 授权已失效，请重新登录")
}

fn valid_token(token: &str) -> bool {
    (1..=4096).contains(&token.len()) && token.bytes().all(|b| b.is_ascii_graphic())
}

impl Github {
    pub fn new(client_id: String, client_secret: String, callback: Url) -> anyhow::Result<Self> {
        let local = matches!(
            callback.host_str(),
            Some("127.0.0.1" | "localhost" | "[::1]")
        );

        anyhow::ensure!(
            (callback.scheme() == "https" || local && callback.scheme() == "http")
                && callback.host().is_some()
                && callback.username().is_empty()
                && callback.password().is_none()
                && callback.fragment().is_none(),
            "Invalid GitHub OAuth callback URL"
        );

        anyhow::ensure!(
            valid_token(&client_id) && valid_token(&client_secret),
            "Missing or invalid GitHub OAuth credentials"
        );

        Ok(Self {
            client: Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .connect_timeout(Duration::from_secs(4))
                .timeout(TIMEOUT)
                .user_agent("better-apiv3")
                .build()?,
            client_id,
            client_secret: client_secret.into(),
            callback,
            oauth: Url::parse("https://github.com/")?,
            api: Url::parse("https://api.github.com/")?,
            requests: Arc::new(Semaphore::new(32)),
        })
    }

    #[cfg(any(test, feature = "demo"))]
    pub(crate) fn for_test(origin: Url) -> anyhow::Result<Self> {
        anyhow::ensure!(
            origin.host_str() == Some("127.0.0.1") && origin.scheme() == "http",
            "Expected a local GitHub simulator"
        );

        let mut github = Self::new(
            "fixture-client".into(),
            "fixture-secret".into(),
            origin.join("control/callback")?,
        )?;
        github.oauth = origin.clone();
        github.api = origin;

        Ok(github)
    }

    #[cfg(test)]
    pub(crate) fn browser_test(backend: url::Url, browser: url::Url) -> Self {
        let mut github = Self::for_test(backend).unwrap();
        assert_eq!(browser.domain(), Some("localhost"));
        github.oauth = browser;
        github
    }

    pub fn authorize(&self, state: &str, challenge: &str) -> Url {
        let mut url = self.oauth.join("login/oauth/authorize").unwrap();
        url.query_pairs_mut().extend_pairs([
            ("client_id", self.client_id.as_str()),
            ("redirect_uri", self.callback.as_str()),
            ("scope", "read:org"),
            ("state", state),
            ("code_challenge", challenge),
            ("code_challenge_method", "S256"),
        ]);

        url
    }

    pub async fn exchange(&self, code: &str, verifier: &str) -> Result<String, ApiError> {
        if !valid_token(code)
            || !(43..=128).contains(&verifier.len())
            || !verifier
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-._~".contains(&b))
        {
            return Err(ApiError::new(
                400,
                "invalid_callback_request",
                "GitHub 登录请求无效",
            ));
        }

        let req = self
            .client
            .post(self.oauth.join("login/oauth/access_token").unwrap())
            .header(header::ACCEPT, "application/json")
            .form(&[
                ("client_id", self.client_id.as_str()),
                ("client_secret", self.client_secret.expose_secret()),
                ("redirect_uri", self.callback.as_str()),
                ("code", code),
                ("code_verifier", verifier),
            ]);

        let (grant, _): (Grant, _) = self.fetch(req, 16 * 1024).await?;
        match grant.error.as_deref() {
            Some("bad_verification_code" | "code_verifier_incorrect") => {
                return Err(invalid_token());
            }
            Some("access_denied") => {
                return Err(ApiError::new(403, "access_denied", "已取消 GitHub 授权"));
            }
            Some(_) => return Err(unavailable()),
            None => {}
        }

        if !grant
            .token_type
            .is_some_and(|s| s.eq_ignore_ascii_case("bearer"))
        {
            return Err(invalid_response());
        }

        grant
            .access_token
            .filter(|t| valid_token(t))
            .ok_or_else(invalid_response)
    }

    pub async fn profile(&self, token: &str) -> Result<Profile, ApiError> {
        let (profile, _): (Profile, _) = self.fetch(self.get(token, "user")?, 128 * 1024).await?;
        if profile.id <= 0 || !valid_token(&profile.login) || profile.login.len() > 255 {
            return Err(ApiError::new(
                502,
                "GITHUB_USER_INVALID",
                "GitHub 返回的身份信息不完整",
            ));
        }

        Ok(profile)
    }

    pub async fn memberships(
        &self,
        token: &str,
        targets: &[Target],
    ) -> Result<Memberships, ApiError> {
        self.lookup(token, targets, Lookup::Refresh).await
    }

    pub async fn lookup(
        &self,
        token: &str,
        targets: &[Target],
        mode: Lookup,
    ) -> Result<Memberships, ApiError> {
        let mut orgs = HashSet::new();
        let mut teams = HashSet::new();

        for target in targets {
            match target {
                Target::Organization(org) => {
                    orgs.insert(Target::Organization(org.to_ascii_lowercase()));
                }
                Target::Team(org, team) => {
                    teams.insert(Target::Team(
                        org.to_ascii_lowercase(),
                        team.to_ascii_lowercase(),
                    ));
                }
                Target::User(_) => {}
            }
        }

        let (organizations, teams) = timeout(TIMEOUT, async {
            tokio::join!(
                self.collect(
                    token,
                    "user/memberships/orgs?state=active",
                    orgs,
                    |member: OrgMembership| {
                        (member.state == "active").then(|| {
                            Target::Organization(member.organization.login.to_ascii_lowercase())
                        })
                    }
                ),
                self.collect(token, "user/teams", teams, |team: Team| {
                    Some(Target::Team(
                        team.organization.login.to_ascii_lowercase(),
                        team.slug.to_ascii_lowercase(),
                    ))
                })
            )
        })
        .await
        .map_err(|_| unavailable())?;

        let mut matches = mode.resolve(organizations)?;
        matches.extend(mode.resolve(teams)?);
        Ok(matches)
    }

    async fn collect<T: DeserializeOwned>(
        &self,
        token: &str,
        path: &str,
        mut wanted: HashSet<Target>,
        target: impl Fn(T) -> Option<Target>,
    ) -> Result<Memberships, ApiError> {
        let mut matches = vec![];
        if wanted.is_empty() {
            return Ok(matches);
        }

        for page in 1..=PAGE_LIMIT {
            let request = self
                .get(token, path)?
                .query(&[("per_page", 100), ("page", page)]);
            let (members, next): (Vec<T>, _) = self.fetch(request, 4 * 1024 * 1024).await?;

            for value in members.into_iter().filter_map(&target) {
                if wanted.remove(&value) {
                    matches.push(value);
                }
            }

            if wanted.is_empty() || !next {
                return Ok(matches);
            }
        }

        Err(unavailable())
    }

    fn get(&self, token: &str, path: &str) -> Result<RequestBuilder, ApiError> {
        if !valid_token(token) {
            return Err(invalid_token());
        }

        Ok(self
            .client
            .get(self.api.join(path).unwrap())
            .bearer_auth(token)
            .header(header::ACCEPT, "application/vnd.github+json")
            .header("x-github-api-version", "2026-03-10"))
    }

    async fn fetch<T: DeserializeOwned>(
        &self,
        request: RequestBuilder,
        limit: usize,
    ) -> Result<(T, bool), ApiError> {
        let _slot = self
            .requests
            .try_acquire()
            .map_err(|_| ApiError::new(503, "GITHUB_BUSY", "GitHub 身份核验暂时繁忙"))?;
        let mut response = request.send().await.map_err(|_| unavailable())?;
        let headers = response.headers();

        match response.status() {
            StatusCode::OK => {}
            StatusCode::UNAUTHORIZED => return Err(invalid_token()),
            status
                if status == StatusCode::TOO_MANY_REQUESTS
                    || status == StatusCode::FORBIDDEN
                        && (headers
                            .get("x-ratelimit-remaining")
                            .is_some_and(|v| v == "0")
                            || headers.contains_key(header::RETRY_AFTER)) =>
            {
                let wait = headers
                    .get(header::RETRY_AFTER)
                    .and_then(|v| v.to_str().ok()?.parse::<u64>().ok())
                    .unwrap_or(60)
                    .clamp(1, 3600);

                return Err(ApiError::new(
                    429,
                    "GITHUB_RATE_LIMITED",
                    "GitHub 请求过于频繁，请稍后重试",
                )
                .retry(wait));
            }
            StatusCode::FORBIDDEN => {
                return Err(ApiError::new(
                    403,
                    "GITHUB_FORBIDDEN",
                    "无法读取 GitHub 身份信息",
                ));
            }
            status if status.is_server_error() => return Err(unavailable()),
            _ => return Err(invalid_response()),
        }

        if response.content_length().is_some_and(|n| n > limit as u64) {
            return Err(invalid_response());
        }

        let mut next = false;
        for link in headers.get_all(header::LINK) {
            let link = link.to_str().map_err(|_| invalid_response())?;
            next |= link
                .split(',')
                .flat_map(|part| part.split(';').skip(1))
                .any(|attr| attr.trim() == "rel=\"next\"");
        }

        let mut data = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| unavailable())? {
            if data.len() + chunk.len() > limit {
                return Err(invalid_response());
            }
            data.extend_from_slice(&chunk);
        }

        Ok((
            serde_json::from_slice(&data).map_err(|_| invalid_response())?,
            next,
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        Json, Router,
        body::Bytes,
        extract::Query,
        http::HeaderMap,
        response::IntoResponse,
        routing::{get, post},
    };
    use serde_json::json;
    use std::collections::HashMap;

    async fn provider(router: Router) -> Github {
        let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = Url::parse(&format!("http://{}/", socket.local_addr().unwrap())).unwrap();
        tokio::spawn(async move { axum::serve(socket, router).await.unwrap() });
        Github::for_test(origin).unwrap()
    }

    #[tokio::test]
    async fn exchanges_code_with_same_redirect_and_verifier_then_reads_profile() {
        let github = provider(
            Router::new()
                .route(
                    "/login/oauth/access_token",
                    post(|headers: HeaderMap, body: Bytes| async move {
                        assert_eq!(headers[header::ACCEPT], "application/json");

                        let form = url::form_urlencoded::parse(&body)
                            .into_owned()
                            .collect::<HashMap<_, _>>();
                        assert_eq!(form["code"], "a+b");
                        assert_eq!(form["client_id"], "fixture-client");
                        assert_eq!(form["client_secret"], "fixture-secret");
                        assert_eq!(form["code_verifier"], "A".repeat(43));

                        assert_eq!(
                            form["redirect_uri"],
                            format!(
                                "http://{}/control/callback",
                                headers[header::HOST].to_str().unwrap()
                            )
                        );

                        Json(json!({"access_token": "fixture-token", "token_type": "bearer"}))
                    }),
                )
                .route(
                    "/user",
                    get(|headers: HeaderMap| async move {
                        assert_eq!(headers[header::AUTHORIZATION], "Bearer fixture-token");
                        Json(json!({"id": 15332, "login": "Sample"}))
                    }),
                ),
        )
        .await;

        assert!(github.exchange("a+b", "invalid").await.is_err());

        let token = github.exchange("a+b", &"A".repeat(43)).await.unwrap();
        let user = github.profile(&token).await.unwrap();
        assert_eq!(user.id, 15332);
        assert_eq!(user.login, "Sample");
    }

    #[tokio::test]
    async fn only_returns_requested_active_memberships_and_uses_fixed_origin_for_every_page() {
        let github = provider(
            Router::new()
                .route(
                    "/user/memberships/orgs",
                    get(|Query(query): Query<HashMap<String, String>>| async move {
                        assert_eq!(query["state"], "active");
                        assert_eq!(query["per_page"], "100");

                        match &query["page"][..] {
                            "1" => (
                                [(header::LINK, "<https://example.invalid/>; rel=\"next\"")],
                                Json(json!([
                                    {"state": "pending", "organization": {"login": "Invited"}},
                                    {"state": "active", "organization": {"login": "Unrelated"}}
                                ])),
                            )
                                .into_response(),
                            "2" => Json(json!([{
                                "state": "active",
                                "organization": {"login": "EXAMPLE"}
                            }]))
                            .into_response(),
                            _ => panic!(),
                        }
                    }),
                )
                .route(
                    "/user/teams",
                    get(|| async {
                        Json(json!([
                            {"organization": {"login": "Other"}, "slug": "Maintainers"},
                            {"organization": {"login": "Example"}, "slug": "Maintainers"}
                        ]))
                    }),
                ),
        )
        .await;

        let active = Target::Organization("example".into());
        let team = Target::Team("example".into(), "maintainers".into());
        let result = github
            .memberships(
                "fixture",
                &[
                    Target::User(12),
                    Target::Organization("invited".into()),
                    active.clone(),
                    team.clone(),
                ],
            )
            .await
            .unwrap();

        assert_eq!(result, vec![active, team]);
    }

    #[tokio::test]
    async fn team_access_denied_at_login_keeps_positive_organization_membership() {
        let github = provider(
            Router::new()
                .route(
                    "/user/memberships/orgs",
                    get(|| async {
                        Json(json!([{"state": "active", "organization": {"login": "sample"}}]))
                    }),
                )
                .route("/user/teams", get(|| async { StatusCode::FORBIDDEN })),
        )
        .await;

        let org = Target::Organization("sample".into());
        let targets = [org.clone(), Target::Team("sample".into(), "team".into())];
        assert_eq!(
            github
                .lookup("fixture", &targets, Lookup::Login { allowlisted: false })
                .await
                .unwrap(),
            vec![org]
        );

        assert_eq!(
            github
                .memberships("fixture", &targets)
                .await
                .unwrap_err()
                .status(),
            StatusCode::FORBIDDEN
        );

        assert!(
            Lookup::Login { allowlisted: true }
                .resolve(Err(invalid_token()))
                .is_err()
        );
    }

    #[tokio::test]
    async fn missing_permissions_and_failed_pages_do_not_look_like_membership_removal() {
        let github = provider(
            Router::new()
                .route(
                    "/user/memberships/orgs",
                    get(|| async {
                        Json(json!([{"state": "active", "organization": {"login": "sample"}}]))
                    }),
                )
                .route(
                    "/user/teams",
                    get(|| async { (StatusCode::FORBIDDEN, [("x-ratelimit-remaining", "0")]) }),
                ),
        )
        .await;

        let org = Target::Organization("sample".into());
        assert_eq!(
            github
                .memberships("fixture", std::slice::from_ref(&org))
                .await
                .unwrap(),
            vec![org.clone()]
        );

        let error = github
            .memberships(
                "fixture",
                &[org, Target::Team("sample".into(), "dev".into())],
            )
            .await
            .unwrap_err();

        assert_eq!(
            error.into_response().status(),
            StatusCode::TOO_MANY_REQUESTS
        );

        assert!(
            github
                .memberships("fixture", &[Target::User(42)])
                .await
                .unwrap()
                .is_empty()
        );
    }

    #[tokio::test]
    async fn rejects_contradictory_grants_unexpected_redirects_and_oversized_bodies() {
        let github = provider(
            Router::new()
                .route(
                    "/login/oauth/access_token",
                    post(|| async {
                        Json(json!({
                            "error": "bad_verification_code",
                            "access_token": "fixture",
                            "token_type": "bearer"
                        }))
                    }),
                )
                .route(
                    "/user",
                    get(|headers: HeaderMap| async move {
                        match headers[header::AUTHORIZATION].to_str().unwrap() {
                            "Bearer expired" => StatusCode::UNAUTHORIZED.into_response(),
                            "Bearer failed" => StatusCode::BAD_GATEWAY.into_response(),
                            "Bearer empty" => {
                                Json(json!({"id": 0, "login": "missing"})).into_response()
                            }
                            "Bearer oversize" => Json(json!({
                                "id": 42,
                                "login": "sample",
                                "name": "x".repeat(128 * 1024)
                            }))
                            .into_response(),
                            _ => axum::response::Redirect::temporary("/elsewhere").into_response(),
                        }
                    }),
                )
                .route(
                    "/elsewhere",
                    get(|| async { Json(json!({"id": 42, "login": "other"})) }),
                ),
        )
        .await;

        assert_eq!(
            github
                .exchange("test", &"v".repeat(43))
                .await
                .unwrap_err()
                .into_response()
                .status(),
            401
        );

        for (token, status) in [
            ("expired", 401),
            ("failed", 503),
            ("empty", 502),
            ("oversize", 502),
            ("redirect", 502),
        ] {
            assert_eq!(
                github
                    .profile(token)
                    .await
                    .unwrap_err()
                    .into_response()
                    .status()
                    .as_u16(),
                status
            );
        }
    }
}
