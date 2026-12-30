use super::{
    github::{Git, ISSUER},
    model::Approval,
};
use axum::{
    Json, Router,
    body::to_bytes,
    extract::{Request, State},
    http::StatusCode,
    response::{IntoResponse, Response},
};
use base64::{
    Engine,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use chrono::Utc;
use jsonwebtoken::{Algorithm, EncodingKey, Header, encode};
use openssl::rsa::Rsa;
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    sync::{Arc, Mutex},
};
use uuid::Uuid;

pub const REPO: &str = "sample/project";

pub struct Fixture {
    pub head: String,
    pub protected: bool,
    pub admin: bool,
    pub runs: BTreeMap<i64, Value>,
    pub inputs: Vec<Value>,
    pub lose_dispatch: bool,
    pub pem: Vec<u8>,
    pub jwks: Value,
    pub metadata_reads: usize,
    pub releases: BTreeMap<i64, Value>,
    pub disconnect: Vec<String>,
    pub tags: BTreeMap<String, String>,
}

pub type Shared = Arc<Mutex<Fixture>>;

pub async fn github() -> (Arc<Git>, Shared) {
    let rsa = Rsa::generate(2048).unwrap();
    let pem = rsa.private_key_to_pem().unwrap();
    let jwks = json!({
        "keys": [{
            "kty": "RSA",
            "use": "sig",
            "alg": "RS256",
            "kid": "test",
            "n": URL_SAFE_NO_PAD.encode(rsa.n().to_vec()),
            "e": URL_SAFE_NO_PAD.encode(rsa.e().to_vec())
        }]
    });

    let state = Arc::new(Mutex::new(Fixture {
        head: "0123456789abcdef0123456789abcdef01234567".into(),
        protected: true,
        admin: true,
        runs: BTreeMap::new(),
        inputs: vec![],
        lose_dispatch: false,
        pem: pem.clone(),
        jwks,
        metadata_reads: 0,
        releases: BTreeMap::new(),
        disconnect: vec![],
        tags: BTreeMap::new(),
    }));

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let router = Router::new().fallback(handler).with_state(state.clone());
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    (Git::mock(&origin, &pem).unwrap(), state)
}

impl Fixture {
    pub fn token(&self, a: &Approval, run: i64, audience: &str) -> String {
        let mut header = Header::new(Algorithm::RS256);
        header.kid = Some("test".into());
        let now = Utc::now().timestamp();

        let claims = json!({
            "iat": now,
            "nbf": now - 5,
            "repository_owner_id": "88",
            "exp": now + 300,
            "iss": ISSUER,
            "aud": audience,
            "jti": Uuid::new_v4(),
            "ref_protected": "true",
            "event_name": "workflow_dispatch",
            "repository": a.repository,
            "repository_id": a.repository_id.to_string(),
            "ref": format!("refs/heads/{}", a.branch),
            "sha": a.commit,
            "workflow_ref": format!(
                "{}/.github/workflows/{}@refs/heads/{}",
                a.repository,
                a.workflow,
                a.branch
            ),
            "workflow_sha": a.commit,
            "job_workflow_ref": format!(
                "{}/.github/workflows/reusable-build.yml@refs/heads/{}",
                a.repository,
                a.branch
            ),
            "job_workflow_sha": a.commit,
            "run_id": run.to_string(),
            "run_attempt": "1"
        });

        encode(
            &header,
            &claims,
            &EncodingKey::from_rsa_pem(&self.pem).unwrap(),
        )
        .unwrap()
    }

    pub fn complete(&mut self, id: i64, success: bool) {
        let r = self.runs.get_mut(&id).unwrap();
        r["status"] = json!("completed");
        r["updated_at"] = json!(Utc::now());
        r["conclusion"] = json!(if success { "success" } else { "failure" });
    }

    fn file(&mut self, path: &str) -> Vec<u8> {
        if path.ends_with("metadata.json") {
            self.metadata_reads += 1;
        }

        match path {
            ".apiv3/release.yml" => br#"
version: 1
sparkle: true
build:
  workflow: build.yml
  reusableWorkflows: [reusable-build.yml]
  followUps: [after.yml]
  versionFile: app/metadata.json
  basePointer: /version/base
  codePointer: /version/code
channels: {stable: stable, beta: beta, nightly: nightly}
platforms:
  windows: {architectures: [x64,arm64], packages: [portable], direct: portable}
  linux: {architectures: [x64,arm64], packages: [tar-gz,deb,rpm], direct: tar-gz}
  macos: {architectures: [x64,arm64], packages: [macos-app,dmg], direct: macos-app}
"#
            .to_vec(),
            "app/metadata.json" => br#"{"version":{"base":"2.15.1","code":524}}"#.to_vec(),
            ".github/workflows/reusable-build.yml" => b"on: workflow_call".to_vec(),
            ".github/workflows/after.yml" => b"{\"on\":{\"workflow_dispatch\":{\"inputs\":{\
                \"tag\":{\"type\":\"string\"},\
                \"apiv3_request\":{\"type\":\"string\"}}}}}"
                .to_vec(),
            ".github/workflows/build.yml" => json!({
                "on": {
                    "workflow_dispatch": {
                        "inputs": {
                            "plan_id": {"type": "string"},
                            "plan_sha256": {"type": "string"},
                            "build_spec": {"type": "string"},
                            "channel": {"type": "choice"},
                            "expected_sha": {"type": "string"},
                            "version": {"type": "string"},
                            "version_code": {"type": "string"}
                        }
                    }
                }
            })
            .to_string()
            .into_bytes(),
            _ => panic!("Unknown fixture path {path}"),
        }
    }
}

async fn handler(State(state): State<Shared>, request: Request) -> Response {
    let path = request.uri().path().to_owned();
    let method = request.method().clone();
    let query = request.uri().query().unwrap_or("").to_string();

    let auth = request
        .headers()
        .get("authorization")
        .and_then(|h| h.to_str().ok())
        .unwrap_or("")
        .to_owned();
    let bytes = to_bytes(request.into_body(), 8 << 20).await.unwrap();
    let data: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    let mut f = state.lock().unwrap();

    if path == "/.well-known/jwks" {
        return Json(f.jwks.clone()).into_response();
    }
    if !auth.starts_with("Bearer ") {
        return StatusCode::UNAUTHORIZED.into_response();
    }

    let repo = json!({
        "id": 77,
        "owner": {"id": 88},
        "full_name": REPO,
        "default_branch": "dev",
        "disabled": false,
        "archived": false
    });

    let local = path.strip_prefix("/repos/sample/project").unwrap_or(&path);
    let result = match local {
        "/app/installations" => json!([{"id": 1, "suspended_at": null}]),
        "/installation/repositories" => json!({"total_count": 1, "repositories": [repo]}),
        "/installation" => {
            let claims = URL_SAFE_NO_PAD
                .decode(auth.split('.').nth(1).unwrap())
                .unwrap();
            let app = serde_json::from_slice::<Value>(&claims).unwrap()["iss"] == "11";

            json!({
                "id": if app { 1 } else { 2 },
                "app_id": if app { 11 } else { 22 },
                "app_slug": if app { "test-build" } else { "test-release" },
                "suspended_at": null,
                "permissions": {
                    "contents": if app { "read" } else { "write" },
                    "actions": "write"
                }
            })
        }
        "/app/installations/1/access_tokens" | "/app/installations/2/access_tokens" => {
            json!({"token": "fixture-app"})
        }
        "" => repo,
        "/user/71" => json!({"id": 71, "login": "tester"}),
        "/collaborators/tester/permission" => {
            json!({"permission": if f.admin { "admin" } else { "read" }, "user": {"id": 71}})
        }
        "/branches" => json!([{"name": "dev", "protected": f.protected}]),
        "/branches/dev" => json!({"protected": f.protected, "commit": {"sha": f.head}}),
        p if p.starts_with("/contents/") => {
            let file = f.file(&p[10..]);
            json!({
                "type": "file",
                "size": file.len(),
                "encoding": "base64",
                "content": STANDARD.encode(file)
            })
        }
        p if p.starts_with("/compare/") => json!({"status": "ahead"}),
        p if p.starts_with("/actions/workflows/") && p.ends_with("/dispatches") => {
            assert_eq!(method, "POST");

            let file = p.split('/').nth(3).unwrap();
            let inputs = data["inputs"].clone();

            let title = if let Some(plan) = inputs["plan_id"].as_str() {
                assert_eq!(inputs.as_object().unwrap().len(), 7);
                let spec: Value =
                    serde_json::from_str(inputs["build_spec"].as_str().unwrap()).unwrap();
                format!("apiv3-{plan}-{}", spec["attempt"])
            } else {
                format!(
                    "apiv3-followup-{}",
                    inputs["apiv3_request"].as_str().unwrap()
                )
            };

            let id = 1001 + f.inputs.len() as i64;
            let info = json!({
                "id": id,
                "event": "workflow_dispatch",
                "head_sha": f.head,
                "head_branch": "dev",
                "path": format!(".github/workflows/{file}"),
                "run_attempt": 1,
                "run_number": id,
                "status": "in_progress",
                "conclusion": null,
                "repository": repo,
                "run_started_at": Utc::now(),
                "updated_at": Utc::now(),
                "display_title": title
            });

            f.runs.insert(id, info);
            f.inputs.push(inputs);

            if f.lose_dispatch {
                f.lose_dispatch = false;
                return StatusCode::GATEWAY_TIMEOUT.into_response();
            }

            json!({"workflow_run_id": id})
        }
        p if p.starts_with("/actions/workflows/") && p.ends_with("/runs") => {
            json!({"workflow_runs": f.runs.values().collect::<Vec<_>>()})
        }
        p if p.starts_with("/actions/workflows/") => {
            json!({"state": "active", "path": format!(".github/workflows/{}", &p[19..])})
        }
        p if p.starts_with("/actions/runs/") => {
            let id = p.split('/').nth(3).unwrap().parse::<i64>().unwrap();
            if p.ends_with("/cancel") {
                f.complete(id, false);
                return StatusCode::NO_CONTENT.into_response();
            }

            f.runs[&id].clone()
        }
        p if p.starts_with("/git/ref/tags/") => {
            let Some(id) = f.tags.get(&p[14..]) else {
                return StatusCode::NOT_FOUND.into_response();
            };
            json!({"object": {"type": "commit", "sha": id}})
        }
        p if p.starts_with("/releases") => {
            let response = release(&mut f, &method, p, &query, &data, &bytes);
            if f.disconnect.first() == Some(&format!("{method} {p}")) {
                f.disconnect.remove(0);
                return StatusCode::GATEWAY_TIMEOUT.into_response();
            }

            return response;
        }
        _ => return StatusCode::NOT_FOUND.into_response(),
    };

    Json(result).into_response()
}

fn release(
    f: &mut Fixture,
    method: &reqwest::Method,
    path: &str,
    query: &str,
    body: &Value,
    bytes: &[u8],
) -> Response {
    let parts = path.split('/').collect::<Vec<_>>();
    let id = parts
        .get(2)
        .and_then(|v| v.parse::<i64>().ok())
        .unwrap_or(1);

    if path == "/releases" && method == reqwest::Method::POST {
        let mut release = body.clone();
        let id = 1 + f.releases.len() as i64;
        release["id"] = json!(id);
        release["assets"] = json!([]);
        f.releases.insert(id, release.clone());

        return Json(release).into_response();
    }

    if path == "/releases" {
        return Json(json!(f.releases.values().collect::<Vec<_>>())).into_response();
    }

    if let Some(tag) = path.strip_prefix("/releases/tags/") {
        return match f
            .releases
            .values()
            .find(|v| v["draft"] == false && v["tag_name"] == tag)
        {
            Some(value) => Json(value.clone()).into_response(),
            None => StatusCode::NOT_FOUND.into_response(),
        };
    }

    let Some(r) = f.releases.get_mut(&id) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    if path.ends_with("/assets") {
        if method == reqwest::Method::POST {
            let name = url::form_urlencoded::parse(query.as_bytes())
                .find(|p| p.0 == "name")
                .unwrap()
                .1
                .into_owned();

            let asset = json!({
                "id": r["assets"].as_array().unwrap().len() + 1,
                "name": name,
                "state": "uploaded",
                "size": bytes.len(),
                "digest": format!("sha256:{}", super::sha(bytes))
            });
            r["assets"].as_array_mut().unwrap().push(asset.clone());

            return Json(asset).into_response();
        }

        return Json(r["assets"].clone()).into_response();
    }

    if method == reqwest::Method::PATCH {
        r.as_object_mut()
            .unwrap()
            .extend(body.as_object().unwrap().clone());

        if r["draft"] == false {
            f.tags.insert(
                r["tag_name"].as_str().unwrap().into(),
                r["target_commitish"].as_str().unwrap().into(),
            );
        }
    }

    Json(r.clone()).into_response()
}
