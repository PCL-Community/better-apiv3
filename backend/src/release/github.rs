use super::{
    Result, conflict, invalid,
    model::{self, Approval, Baseline, Descriptor, Input, Source},
    sha,
};
use crate::{
    config::{AppIdentity, ReleaseConfig},
    http::ApiError,
};
use base64::{Engine, engine::general_purpose::STANDARD};
use chrono::Utc;
use jsonwebtoken::{
    Algorithm, DecodingKey, EncodingKey, Header, Validation, decode, decode_header, encode,
    jwk::JwkSet,
};
use reqwest::{Client, Method, RequestBuilder, Response, StatusCode};
use secrecy::{ExposeSecret, SecretString};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    env, fs,
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::sync::{Mutex, Semaphore};

pub const ISSUER: &str = "https://token.actions.githubusercontent.com";
const API: &str = "https://api.github.com";
const API_VERSION: &str = "2026-03-10";

fn unavailable() -> ApiError {
    ApiError::new(503, "GITHUB_REQUEST_FAILED", "暂时无法访问 GitHub")
}

fn denied() -> ApiError {
    ApiError::new(
        403,
        "GITHUB_REPOSITORY_ACCESS",
        "请检查仓库管理权限和 GitHub App 安装状态",
    )
}

fn invalid_build() -> ApiError {
    ApiError::new(403, "BUILD_IDENTITY_INVALID", "构建身份与计划不符")
}

fn workflow_error() -> ApiError {
    conflict(
        "BUILD_WORKFLOW_INVALID",
        "请检查工作流文件、触发方式和输入参数",
    )
}

fn field<'a>(value: &'a Value, name: &str) -> Result<&'a str> {
    value[name].as_str().ok_or_else(unavailable)
}

fn id(v: &Value) -> Result<i64> {
    v.as_i64()
        .filter(|id| *id > 0 && *id <= 9007199254740991)
        .ok_or_else(unavailable)
}

struct AppKey {
    identity: AppIdentity,
    key: EncodingKey,
}

impl AppKey {
    fn load(config: &AppIdentity, variable: &str) -> anyhow::Result<Self> {
        let path = env::var(variable).map_err(|_| anyhow::anyhow!("Set {variable}"))?;
        let key = EncodingKey::from_rsa_pem(&fs::read(path)?)?;

        Ok(Self {
            identity: config.clone(),
            key,
        })
    }

    fn token(&self) -> Result<SecretString> {
        let now = Utc::now().timestamp();
        let jwt = encode(
            &Header::new(Algorithm::RS256),
            &json!({
                "iat": now - 60,
                "exp": now + 540,
                "iss": self.identity.id.to_string()
            }),
            &self.key,
        )
        .map_err(|_| ApiError::new(503, "GITHUB_APP_INVALID", "GitHub App 私钥无效"))?;

        Ok(jwt.into())
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub enum Purpose {
    Build,
    Release,
}

pub struct Git {
    pub(super) client: Client,
    pub(crate) api: String,
    pub(super) uploads: String,
    jwks_url: String,
    jwks: Mutex<Option<(Instant, JwkSet)>>,
    build: AppKey,
    release: Option<AppKey>,
    release_name: Option<String>,
    slots: Semaphore,
    tokens: moka::future::Cache<(i64, Purpose, String), SecretString>,
}

#[derive(Serialize, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct InstallUrls {
    pub build: String,
    pub release: Option<String>,
}

#[derive(Serialize, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryList {
    items: Vec<RepositoryChoice>,
    partial: bool,
    install: InstallUrls,
}

#[derive(Serialize, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
struct RepositoryChoice {
    repository: String,
    branch: String,
    repository_id: i64,
}

#[derive(Serialize, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct BranchList {
    items: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Connection {
    pub repository: String,
    pub branch: String,
    pub github: bool,
}

#[derive(Deserialize, Serialize, Debug, Clone)]
pub struct Run {
    pub id: i64,
    pub event: String,
    pub head_sha: String,
    pub head_branch: String,
    pub path: String,
    pub run_attempt: i32,
    pub run_number: i64,
    pub status: String,
    pub conclusion: Option<String>,
    pub repository: RunRepository,
    pub display_title: String,
    pub run_started_at: chrono::DateTime<Utc>,
    pub updated_at: chrono::DateTime<Utc>,
}

#[derive(Deserialize, Serialize, Debug, Clone)]
pub struct RunRepository {
    pub id: i64,
    pub full_name: String,
    pub owner: RunOwner,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct RunOwner {
    pub id: i64,
}

impl Run {
    pub fn matches(
        &self,
        source: &Source,
        workflow: &str,
        title: &str,
        commit: Option<&str>,
    ) -> bool {
        self.id > 0
            && self.run_number > 0
            && self.event == "workflow_dispatch"
            && self.repository.id == source.repository_id
            && self.repository.full_name == source.repository
            && self.repository.owner.id == source.owner_id
            && self.head_branch == source.branch
            && self.path == format!(".github/workflows/{workflow}")
            && self.display_title == title
            && commit.is_none_or(|s| s == self.head_sha)
            && self.run_attempt == 1
    }
}

pub async fn limited(mut resp: Response, limit: usize) -> Result<Vec<u8>> {
    if resp.content_length().is_some_and(|n| n > limit as u64) {
        return Err(unavailable());
    }

    let mut body = vec![];
    while let Some(chunk) = resp.chunk().await.map_err(|_| unavailable())? {
        if body.len().saturating_add(chunk.len()) > limit {
            return Err(unavailable());
        }
        body.extend_from_slice(&chunk);
    }

    Ok(body)
}

pub fn segment(value: &str) -> String {
    url::form_urlencoded::byte_serialize(value.as_bytes()).collect()
}

impl Git {
    pub fn web(cfg: &ReleaseConfig) -> anyhow::Result<Arc<Self>> {
        let mut git = Self::configured(
            AppKey::load(&cfg.build_app, "APIV3_BUILD_APP_KEY_FILE")?,
            None,
        )?;
        git.release_name = cfg.release_app.as_ref().map(|app| app.slug.clone());

        Ok(Arc::new(git))
    }

    pub fn new(cfg: &ReleaseConfig) -> anyhow::Result<Arc<Self>> {
        let build = AppKey::load(&cfg.build_app, "APIV3_BUILD_APP_KEY_FILE")?;
        let release = cfg
            .release_app
            .as_ref()
            .map(|app| AppKey::load(app, "APIV3_RELEASE_APP_KEY_FILE"))
            .transpose()?;

        if release.is_some() {
            anyhow::ensure!(
                fs::read(env::var("APIV3_BUILD_APP_KEY_FILE")?)?
                    != fs::read(env::var("APIV3_RELEASE_APP_KEY_FILE")?)?,
                "The two GitHub Apps must have different keys"
            );
        }

        Ok(Arc::new(Self::configured(build, release)?))
    }

    fn configured(build: AppKey, release: Option<AppKey>) -> anyhow::Result<Self> {
        Ok(Self {
            client: Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(15))
                .connect_timeout(Duration::from_secs(5))
                .user_agent("apiv3-release")
                .build()?,
            api: API.to_string(),
            uploads: "https://uploads.github.com".into(),
            jwks_url: format!("{ISSUER}/.well-known/jwks"),
            build,
            release_name: release.as_ref().map(|app| app.identity.slug.clone()),
            release,
            slots: Semaphore::new(24),
            jwks: Mutex::new(None),
            tokens: moka::future::Cache::builder()
                .max_capacity(512)
                .time_to_live(Duration::from_secs(300))
                .build(),
        })
    }

    #[cfg(any(test, feature = "demo"))]
    pub(crate) fn mock(origin: &str, pem: &[u8]) -> anyhow::Result<Arc<Self>> {
        let key = EncodingKey::from_rsa_pem(pem)?;
        let app = |id, slug: &str| AppKey {
            identity: AppIdentity {
                id,
                slug: slug.into(),
            },
            key: key.clone(),
        };

        let mut git = Self::configured(app(11, "test-build"), Some(app(22, "test-release")))?;
        git.api = origin.into();
        git.uploads = origin.into();
        git.jwks_url = format!("{origin}/.well-known/jwks");

        Ok(Arc::new(git))
    }

    pub fn install_urls(&self) -> InstallUrls {
        #[cfg(feature = "demo")]
        if self.api.starts_with("http://127.0.0.1:") {
            return InstallUrls {
                build: "/preview?github=1".into(),
                release: Some("/preview?github=1".into()),
            };
        }

        let url = |slug: &str| format!("https://github.com/apps/{slug}/installations/new");
        InstallUrls {
            build: url(&self.build.identity.slug),
            release: self.release_name.as_deref().map(url),
        }
    }

    fn app(&self, purpose: Purpose) -> Result<&AppKey> {
        if purpose == Purpose::Release {
            return self
                .release
                .as_ref()
                .ok_or_else(|| conflict("GITHUB_RELEASE_ACCESS", "请配置发布 App"));
        }

        Ok(&self.build)
    }

    fn signed(&self, token: &SecretString, method: Method, url: String) -> RequestBuilder {
        self.client
            .request(method, url)
            .header("accept", "application/vnd.github+json")
            .header("x-github-api-version", API_VERSION)
            .bearer_auth(token.expose_secret())
    }

    async fn raw(
        &self,
        token: &SecretString,
        method: Method,
        path: &str,
        body: Option<&Value>,
    ) -> Result<Value> {
        let _slot = self.slots.try_acquire().map_err(|_| unavailable())?;
        let mut req = self.signed(token, method, format!("{}{path}", self.api));

        if let Some(data) = body {
            req = req.json(data);
        }

        let resp = req.send().await.map_err(|_| unavailable())?;
        match resp.status() {
            StatusCode::NOT_FOUND => {
                return Err(ApiError::new(
                    404,
                    "GITHUB_NOT_FOUND",
                    "GitHub 上未找到对应资源",
                ));
            }
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => return Err(denied()),
            StatusCode::TOO_MANY_REQUESTS => {
                return Err(
                    ApiError::new(429, "GITHUB_REQUEST_DENIED", "GitHub 限流，请稍后重试")
                        .retry(60),
                );
            }
            StatusCode::NO_CONTENT => return Ok(Value::Null),
            s if s.is_client_error() => {
                return Err(conflict("GITHUB_REQUEST_REJECTED", "GitHub 拒绝了本次操作"));
            }
            s if !s.is_success() => return Err(unavailable()),
            _ => {}
        }

        serde_json::from_slice(&limited(resp, 4 << 20).await?).map_err(|_| unavailable())
    }

    async fn installation(&self, app: &AppKey, repo: &str, purpose: Purpose) -> Result<i64> {
        if !model::source_name(repo) {
            return Err(invalid("repository"));
        }

        let data = self
            .raw(
                &app.token()?,
                Method::GET,
                &format!("/repos/{repo}/installation"),
                None,
            )
            .await
            .map_err(|e| if e.status() == 404 { denied() } else { e })?;

        if data["app_id"] != app.identity.id
            || data["app_slug"] != app.identity.slug
            || !data["suspended_at"].is_null()
        {
            return Err(denied());
        }

        let perms = &data["permissions"];
        if match purpose {
            Purpose::Build => perms["actions"] != "write" || perms["contents"] != "read",
            Purpose::Release => perms["contents"] != "write",
        } {
            return Err(ApiError::new(
                403,
                "GITHUB_APP_PERMISSIONS",
                "GitHub App 权限不足",
            ));
        }

        id(&data["id"])
    }

    async fn mint(
        &self,
        app: &AppKey,
        installation: i64,
        repo: Option<i64>,
        permissions: Value,
    ) -> Result<SecretString> {
        let mut payload = json!({"permissions": permissions});
        if let Some(repo) = repo {
            payload["repository_ids"] = json!([repo])
        }

        let data = self
            .raw(
                &app.token()?,
                Method::POST,
                &format!("/app/installations/{installation}/access_tokens"),
                Some(&payload),
            )
            .await?;

        let token = field(&data, "token")?;
        if token.is_empty() {
            return Err(denied());
        }

        Ok(token.to_string().into())
    }

    async fn token(&self, repo: &str, repo_id: i64, purpose: Purpose) -> Result<SecretString> {
        let key = (repo_id, purpose, repo.to_owned());
        let app = self.app(purpose)?;

        self.tokens
            .try_get_with(key, async {
                let installation = self.installation(app, repo, purpose).await?;
                let permissions = if purpose == Purpose::Build {
                    json!({"actions": "write", "contents": "read"})
                } else {
                    json!({"contents": "write"})
                };

                self.mint(app, installation, Some(repo_id), permissions)
                    .await
            })
            .await
            .map_err(|e| (*e).clone())
    }

    pub async fn request(
        &self,
        source: &Source,
        purpose: Purpose,
        method: Method,
        path: &str,
        body: Option<&Value>,
    ) -> Result<Value> {
        let token = self
            .token(&source.repository, source.repository_id, purpose)
            .await?;

        let result = self
            .raw(
                &token,
                method,
                &format!("/repos/{}{path}", source.repository),
                body,
            )
            .await;

        if result.as_ref().is_err_and(|e| e.status() == 403) {
            self.tokens
                .invalidate(&(source.repository_id, purpose, source.repository.clone()))
                .await;
        }

        result
    }

    pub async fn upload_asset(
        &self,
        source: &Source,
        release: i64,
        name: &str,
        bytes: i64,
        body: reqwest::Body,
    ) -> Result<Value> {
        let token = self
            .token(&source.repository, source.repository_id, Purpose::Release)
            .await?;

        let url = format!(
            "{}/repos/{}/releases/{release}/assets?name={}",
            self.uploads,
            source.repository,
            segment(name)
        );

        let res = self
            .signed(&token, Method::POST, url)
            .header("content-type", "application/octet-stream")
            .header("content-length", bytes)
            .timeout(Duration::from_secs(1800))
            .body(body)
            .send()
            .await
            .map_err(|_| unavailable())?;

        if !res.status().is_success() {
            return Err(unavailable());
        }

        serde_json::from_slice(&limited(res, 1 << 20).await?).map_err(|_| unavailable())
    }

    async fn can_manage(&self, token: &SecretString, user: i64, repo: &str) -> Result<()> {
        let actor = self
            .raw(token, Method::GET, &format!("/user/{user}"), None)
            .await?;
        if actor["id"] != user {
            return Err(denied());
        }

        let login = segment(field(&actor, "login")?);
        let data = self
            .raw(
                token,
                Method::GET,
                &format!("/repos/{repo}/collaborators/{login}/permission"),
                None,
            )
            .await?;

        if data["permission"] != "admin" || data["user"]["id"] != user {
            return Err(denied());
        }

        Ok(())
    }

    pub async fn options(&self, user: i64) -> Result<RepositoryList> {
        let app = &self.build;
        let entries = self
            .raw(
                &app.token()?,
                Method::GET,
                "/app/installations?per_page=11",
                None,
            )
            .await?;

        let entries = entries.as_array().ok_or_else(unavailable)?;
        let mut items = vec![];
        let mut truncated = entries.len() > 10;

        for entry in entries.iter().take(10) {
            if !entry["suspended_at"].is_null() {
                continue;
            }

            let token = self
                .mint(app, id(&entry["id"])?, None, json!({"metadata": "read"}))
                .await?;

            let data = self
                .raw(
                    &token,
                    Method::GET,
                    "/installation/repositories?per_page=100",
                    None,
                )
                .await?;

            let repos = data["repositories"].as_array().ok_or_else(unavailable)?;
            truncated |= data["total_count"]
                .as_u64()
                .is_some_and(|n| n > repos.len() as u64);

            for r in repos
                .iter()
                .filter(|r| r["archived"] == false && r["disabled"] == false)
            {
                let repo = field(r, "full_name")?;
                if !model::source_name(repo) {
                    continue;
                }

                if self.can_manage(&token, user, repo).await.is_ok() {
                    items.push(RepositoryChoice {
                        repository: repo.into(),
                        branch: field(r, "default_branch")?.into(),
                        repository_id: id(&r["id"])?,
                    });
                }

                if items.len() >= 100 {
                    truncated = true;
                    break;
                }
            }
        }

        Ok(RepositoryList {
            items,
            partial: truncated,
            install: self.install_urls(),
        })
    }

    async fn repository(&self, repo: &str, user: i64) -> Result<(String, i64, i64, SecretString)> {
        if !model::source_name(repo) {
            return Err(invalid("repository"));
        }

        let installation = self.installation(&self.build, repo, Purpose::Build).await?;
        let token = self
            .mint(&self.build, installation, None, json!({"metadata": "read"}))
            .await?;
        let info = self
            .raw(&token, Method::GET, &format!("/repos/{repo}"), None)
            .await?;

        if !repo.eq_ignore_ascii_case(field(&info, "full_name")?)
            || info["archived"] != false
            || info["disabled"] != false
        {
            return Err(denied());
        }

        let repo = field(&info, "full_name")?;
        self.can_manage(&token, user, repo).await?;
        let repository_id = id(&info["id"])?;
        let token = self.token(repo, repository_id, Purpose::Build).await?;

        Ok((
            repo.to_owned(),
            repository_id,
            id(&info["owner"]["id"])?,
            token,
        ))
    }

    pub async fn branches(&self, repo: &str, user: i64) -> Result<BranchList> {
        let (name, _, _, token) = self.repository(repo, user).await?;
        let branches = self
            .raw(
                &token,
                Method::GET,
                &format!("/repos/{name}/branches?protected=true&per_page=100"),
                None,
            )
            .await?;

        let items = branches
            .as_array()
            .ok_or_else(unavailable)?
            .iter()
            .filter(|v| v["protected"] == true)
            .filter_map(|v| v["name"].as_str())
            .filter(|v| model::branch(v))
            .map(str::to_owned)
            .collect::<Vec<_>>();

        Ok(BranchList { items })
    }

    pub async fn inspect(&self, input: &Connection, user: i64) -> Result<Source> {
        if !model::branch(&input.branch) {
            return Err(invalid("branch"));
        }
        if input.github && self.release_name.is_none() {
            return Err(conflict("GITHUB_RELEASE_ACCESS", "请配置发布 App"));
        }

        let (name, repository_id, owner_id, token) =
            self.repository(&input.repository, user).await?;
        let repo = name.as_str();
        let commit = self.protected(&token, repo, &input.branch).await?;

        let spec = self
            .contents(&token, repo, ".apiv3/release.yml", &commit)
            .await
            .map_err(|e| {
                if e.status() == 404 {
                    conflict("BUILD_DESCRIPTOR_MISSING", "仓库中没有 .apiv3/release.yml")
                } else {
                    e
                }
            })?;

        let descriptor = Descriptor::parse(&spec)?;
        let b = &descriptor.build;
        let bytes = self
            .contents(&token, repo, &b.version_file, &commit)
            .await?;
        let baseline = descriptor.source_version(&bytes)?;
        let mut workflows = BTreeMap::new();
        let mut follow_up_inputs = BTreeMap::new();

        for file in std::iter::once(&b.workflow)
            .chain(&b.reusable_workflows)
            .chain(b.follow_ups.iter().filter(|_| input.github))
        {
            let reusable = b.reusable_workflows.contains(file);
            let follow = b.follow_ups.contains(file);

            if !reusable {
                let status = self
                    .raw(
                        &token,
                        Method::GET,
                        &format!("/repos/{repo}/actions/workflows/{file}"),
                        None,
                    )
                    .await?;

                if status["state"] != "active"
                    || status["path"] != format!(".github/workflows/{file}")
                {
                    return Err(conflict(
                        "BUILD_WORKFLOW_DISABLED",
                        "请检查工作流是否已注册并启用",
                    ));
                }
            }

            let bytes = self
                .contents(&token, repo, &format!(".github/workflows/{file}"), &commit)
                .await?;
            let extra = workflow_file(&bytes, reusable, follow)?;

            if follow {
                follow_up_inputs.insert(file.to_owned(), extra);
            }

            workflows.insert(file.to_owned(), sha(&bytes));
        }

        Ok(Source {
            repository: repo.to_owned(),
            repository_id,
            owner_id,
            branch: input.branch.clone(),
            github: input.github,
            commit,
            baseline,
            descriptor,
            workflows,
            follow_up_inputs,
        })
    }

    async fn protected(&self, token: &SecretString, repo: &str, branch: &str) -> Result<String> {
        let data = self
            .raw(
                token,
                Method::GET,
                &format!("/repos/{repo}/branches/{}", segment(branch)),
                None,
            )
            .await?;

        if data["protected"] != true {
            return Err(conflict("UNPROTECTED_REF", "仅能从受保护分支发布"));
        }

        let commit = field(&data["commit"], "sha")?;
        if !model::commit(commit) {
            return Err(unavailable());
        }

        Ok(commit.into())
    }

    pub async fn head(&self, source: &Source) -> Result<String> {
        let token = self
            .token(&source.repository, source.repository_id, Purpose::Build)
            .await?;
        self.protected(&token, &source.repository, &source.branch)
            .await
    }

    async fn contents(
        &self,
        token: &SecretString,
        repo: &str,
        path: &str,
        commit: &str,
    ) -> Result<Vec<u8>> {
        if !model::path(path) || !model::commit(commit) {
            return Err(invalid("path"));
        }

        let data = self
            .raw(
                token,
                Method::GET,
                &format!("/repos/{repo}/contents/{path}?ref={commit}"),
                None,
            )
            .await?;

        if data["encoding"] != "base64" || data["type"] != "file" {
            return Err(workflow_error());
        }

        let content = field(&data, "content")?.replace(['\n', '\r'], "");
        let bytes = STANDARD.decode(content).map_err(|_| workflow_error())?;
        if bytes.len() > 1 << 20 || data["size"] != bytes.len() {
            return Err(workflow_error());
        }

        Ok(bytes)
    }

    pub async fn version(&self, source: &Source, commit: &str) -> Result<Baseline> {
        let token = self
            .token(&source.repository, source.repository_id, Purpose::Build)
            .await?;

        let bytes = self
            .contents(
                &token,
                &source.repository,
                &source.descriptor.build.version_file,
                commit,
            )
            .await?;

        source.descriptor.source_version(&bytes)
    }

    pub async fn verify_workflows(&self, source: &Source, commit: &str) -> Result<()> {
        let token = self
            .token(&source.repository, source.repository_id, Purpose::Build)
            .await?;

        for (name, digest) in &source.workflows {
            let bytes = self
                .contents(
                    &token,
                    &source.repository,
                    &format!(".github/workflows/{name}"),
                    commit,
                )
                .await?;

            if sha(&bytes) != *digest {
                return Err(conflict(
                    "BUILD_PROFILE_INVALID",
                    "工作流已修改，请重新关联仓库并确认签名策略",
                ));
            }
        }

        Ok(())
    }

    pub async fn dispatch(&self, source: &Source, workflow: &str, inputs: &Value) -> Result<i64> {
        let data = self
            .request(
                source,
                Purpose::Build,
                Method::POST,
                &format!("/actions/workflows/{workflow}/dispatches"),
                Some(&json!({"ref": source.branch, "inputs": inputs})),
            )
            .await?;

        id(&data["workflow_run_id"])
    }

    pub async fn find(
        &self,
        source: &Source,
        workflow: &str,
        title: &str,
        commit: Option<&str>,
    ) -> Result<Option<i64>> {
        let mut ids = vec![];
        for page in 1..=10 {
            let mut path = format!(
                "/actions/workflows/{workflow}/runs?event=workflow_dispatch\
                 &branch={}&per_page=100&page={page}",
                segment(&source.branch)
            );

            if let Some(sha) = commit {
                path.push_str(&format!("&head_sha={sha}"))
            }

            let data = self
                .request(source, Purpose::Build, Method::GET, &path, None)
                .await?;
            let list = data["workflow_runs"].as_array().ok_or_else(unavailable)?;

            for item in list {
                let run: Run = parse(item.clone())?;
                if run.matches(source, workflow, title, commit) {
                    ids.push(run.id);
                }
            }

            if list.len() < 100 {
                break;
            }
            if page == 10 {
                return Err(conflict("AMBIGUOUS_RUN", "无法确认唯一的工作流运行"));
            }
        }

        if ids.len() > 1 {
            return Err(conflict("AMBIGUOUS_RUN", "发现多个匹配的工作流运行"));
        }

        Ok(ids.pop())
    }

    pub async fn run(&self, source: &Source, id: i64) -> Result<Run> {
        let run: Run = parse(
            self.request(
                source,
                Purpose::Build,
                Method::GET,
                &format!("/actions/runs/{id}"),
                None,
            )
            .await?,
        )?;

        if run.id != id {
            return Err(invalid_build());
        }

        Ok(run)
    }

    pub async fn cancel(&self, source: &Source, id: i64) -> Result<()> {
        self.request(
            source,
            Purpose::Build,
            Method::POST,
            &format!("/actions/runs/{id}/cancel"),
            Some(&json!({})),
        )
        .await?;

        Ok(())
    }

    pub async fn oidc(&self, token: &str, audience: &str, approval: &Approval) -> Result<Claims> {
        let header = decode_header(token).map_err(|_| invalid_build())?;
        if header.alg != Algorithm::RS256 {
            return Err(invalid_build());
        }

        let kid = header.kid.ok_or_else(invalid_build)?;
        let key = {
            let mut jwks = self.jwks.lock().await;
            if jwks.as_ref().is_none_or(|(time, keys)| {
                time.elapsed() > Duration::from_secs(600)
                    || (keys.find(&kid).is_none() && time.elapsed() > Duration::from_secs(30))
            }) {
                let res = self
                    .client
                    .get(&self.jwks_url)
                    .send()
                    .await
                    .map_err(|_| unavailable())?;

                if !res.status().is_success() {
                    return Err(unavailable());
                }

                *jwks = Some((
                    Instant::now(),
                    serde_json::from_slice(&limited(res, 256 << 10).await?)
                        .map_err(|_| unavailable())?,
                ));
            }

            let jwk = jwks
                .as_ref()
                .and_then(|(_, set)| set.find(&kid))
                .ok_or_else(invalid_build)?;
            DecodingKey::from_jwk(jwk).map_err(|_| invalid_build())?
        };

        let mut validation = Validation::new(Algorithm::RS256);
        validation.set_audience(&[audience]);
        validation.set_issuer(&[ISSUER]);
        validation.leeway = 5;
        validation.validate_nbf = true;

        let claims = decode::<Claims>(token, &key, &validation)
            .map_err(|_| invalid_build())?
            .claims;
        claims.verify(approval, audience)?;

        Ok(claims)
    }
}

fn parse<T: DeserializeOwned>(v: Value) -> Result<T> {
    serde_json::from_value(v).map_err(|_| unavailable())
}

#[derive(Deserialize, Serialize, Clone)]
pub struct Claims {
    aud: String,
    iss: String,
    iat: i64,
    nbf: i64,
    repository_owner_id: String,
    exp: i64,
    pub(crate) jti: String,
    repository: String,
    repository_id: String,
    sha: String,
    #[serde(rename = "ref")]
    branch: String,
    event_name: String,
    ref_protected: Value,
    workflow_ref: String,
    workflow_sha: String,
    job_workflow_ref: Option<String>,
    job_workflow_sha: Option<String>,
    pub run_id: String,
    pub run_attempt: String,
}

impl Claims {
    pub fn run(&self) -> Result<i64> {
        self.run_id
            .parse()
            .ok()
            .filter(|n: &i64| *n > 0 && n.to_string() == self.run_id && *n <= 9007199254740991)
            .ok_or_else(invalid_build)
    }

    pub fn verify(&self, a: &Approval, audience: &str) -> Result<()> {
        self.verify_at(a, audience, Utc::now().timestamp())
    }

    fn verify_at(&self, a: &Approval, audience: &str, now: i64) -> Result<()> {
        let branch = format!("refs/heads/{}", a.branch);
        let workflow = |name: &str| format!("{}/.github/workflows/{name}@{branch}", a.repository);
        let jobs = &a.snapshot.source.descriptor.build.reusable_workflows;

        if self.aud != audience
            || self.iss != ISSUER
            || self.jti.is_empty()
            || self.iat < now - 365
            || self.iat > now + 5
            || self.exp < now - 5
            || self.exp <= self.iat
            || self.nbf > now + 5
            || self.exp - self.iat > 600
            || self.repository_owner_id != a.snapshot.source.owner_id.to_string()
            || self.repository != a.repository
            || self.repository_id != a.repository_id.to_string()
            || self.sha != a.commit
            || self.branch != branch
            || self.event_name != "workflow_dispatch"
            || self.workflow_ref != workflow(&a.workflow)
            || self.workflow_sha != a.commit
            || (self.ref_protected != true && self.ref_protected != "true")
            || self.run_attempt != "1"
            || self.job_workflow_ref.is_some() != self.job_workflow_sha.is_some()
            || self.job_workflow_ref.as_ref().is_some_and(|j| {
                self.job_workflow_sha.as_deref() != Some(&a.commit)
                    || !std::iter::once(&a.workflow)
                        .chain(jobs)
                        .any(|w| workflow(w) == *j)
            })
        {
            return Err(invalid_build());
        }

        self.run()?;
        Ok(())
    }
}

pub fn live(keys: &JwkSet, token: &str, audience: &str) -> Result<Claims> {
    let header = decode_header(token).map_err(|_| invalid_build())?;
    let kid = header.kid.ok_or_else(invalid_build)?;
    let mut found = keys
        .keys
        .iter()
        .filter(|k| k.common.key_id.as_ref() == Some(&kid));
    let key = DecodingKey::from_jwk(found.next().ok_or_else(invalid_build)?)
        .map_err(|_| invalid_build())?;

    if header.alg != Algorithm::RS256 || found.next().is_some() {
        return Err(invalid_build());
    }

    let mut v = Validation::new(Algorithm::RS256);
    v.set_audience(&[audience]);
    v.set_issuer(&[ISSUER]);
    v.validate_nbf = true;
    v.leeway = 5;

    Ok(decode::<Claims>(token, &key, &v)
        .map_err(|_| invalid_build())?
        .claims)
}

pub fn archived(
    jwks: &JwkSet,
    token: &str,
    audience: &str,
    a: &Approval,
    run: &Run,
    received: chrono::DateTime<Utc>,
) -> Result<Claims> {
    let h = decode_header(token).map_err(|_| invalid_build())?;
    let kid = h.kid.ok_or_else(invalid_build)?;
    let mut matches = jwks
        .keys
        .iter()
        .filter(|key| key.common.key_id.as_ref() == Some(&kid));
    let key = DecodingKey::from_jwk(matches.next().ok_or_else(invalid_build)?)
        .map_err(|_| invalid_build())?;

    if matches.next().is_some() || h.alg != Algorithm::RS256 {
        return Err(invalid_build());
    }

    let mut v = Validation::new(Algorithm::RS256);
    v.set_audience(&[audience]);
    v.set_issuer(&[ISSUER]);
    // A completed run can outlive its upload token.
    // Check the original receipt time inside the run below.
    v.validate_exp = false;

    let c = decode::<Claims>(token, &key, &v)
        .map_err(|_| invalid_build())?
        .claims;
    c.verify_at(a, audience, received.timestamp())?;

    if c.run()? != run.id
        || c.iat < run.run_started_at.timestamp() - 10
        || c.iat < a.issued_at.timestamp() - 10
        || received.timestamp() > run.updated_at.timestamp() + 10
        || received > a.expires_at
        || received.timestamp() > Utc::now().timestamp() + 5
    {
        return Err(invalid_build());
    }

    Ok(c)
}

fn workflow_file(bytes: &[u8], reusable: bool, follow: bool) -> Result<BTreeMap<String, Input>> {
    let yaml: Value =
        serde_saphyr::from_str(std::str::from_utf8(bytes).map_err(|_| workflow_error())?)
            .map_err(|_| workflow_error())?;
    let on = &yaml["on"];

    if reusable {
        if on == "workflow_call"
            || on.get("workflow_call").is_some()
            || on
                .as_array()
                .is_some_and(|v| v.iter().any(|x| x == "workflow_call"))
        {
            return Ok(BTreeMap::new());
        }

        return Err(workflow_error());
    }

    let fields = on["workflow_dispatch"]["inputs"]
        .as_object()
        .ok_or_else(workflow_error)?;

    let expected: &[&str] = if follow {
        &["tag", "apiv3_request"]
    } else {
        &[
            "plan_id",
            "expected_sha",
            "channel",
            "version",
            "version_code",
            "build_spec",
            "plan_sha256",
        ]
    };

    if expected.iter().any(|k| {
        !fields.contains_key(*k)
            || !matches!(fields[*k]["type"].as_str(), Some("string" | "choice"))
    }) {
        return Err(workflow_error());
    }

    let mut extra = BTreeMap::new();
    for (k, v) in fields {
        if expected.contains(&k.as_str()) {
            continue;
        }

        let required = v["required"] == true && v.get("default").is_none();
        if !follow && required {
            return Err(workflow_error());
        }

        extra.insert(
            k.clone(),
            Input {
                kind: v["type"].as_str().unwrap_or("string").into(),
                options: v["options"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                    .map(str::to_owned)
                    .collect(),
                required,
            },
        );
    }

    Ok(extra)
}
