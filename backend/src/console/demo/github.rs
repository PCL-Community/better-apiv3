use crate::release::github::Git;
use axum::{Json, Router, extract::Request, http::StatusCode};
use base64::{
    Engine,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use openssl::rsa::Rsa;
use serde_json::{Value, json};
use std::sync::Arc;
use tokio::net::TcpListener;
use url::Url;

pub const COMMIT: &str = "d43a12b7b9319aae36f84c61e98f3397d939bbe4";
const REPOS: [&str; 3] = ["pcl-ce", "toolkit", "without-config"];

const DESCRIPTOR: &str = /* language=YAML */
    r#"
version: 1
sparkle: true
build:
  workflow: publish.yml
  versionFile: metadata.json
  basePointer: /version/base
  codePointer: /version/code
channels:
  stable: stable
  beta: beta
  nightly: nightly
platforms:
  windows:
    architectures: [ x64, arm64 ]
    packages: [ portable, zip ]
    direct: portable
  linux:
    architectures: [ x64, arm64 ]
    packages: [ tar-gz, deb, rpm ]
    direct: tar-gz
  macos:
    architectures: [ x64, arm64 ]
    packages: [ macos-app, dmg ]
    direct: macos-app
"#;

pub async fn serve() -> anyhow::Result<(Url, Arc<Git>)> {
    let key = Rsa::generate(2048)?.private_key_to_pem()?;
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let origin = format!("http://{}", listener.local_addr()?);
    let git = Git::mock(&origin, &key)?;

    tokio::spawn(async move {
        if let Err(err) = axum::serve(listener, Router::new().fallback(repository)).await {
            eprintln!("Preview provider: {err}");
        }
    });

    Ok((origin.parse()?, git))
}

fn info((i, name): (usize, &&str)) -> Value {
    json!({
        "id": 77 + i,
        "owner": {"id": 88},
        "full_name": format!("pcl-preview/{name}"),
        "default_branch": "main",
        "disabled": false,
        "archived": false
    })
}

fn contents(text: &str) -> Value {
    json!({
        "type": "file",
        "size": text.len(),
        "encoding": "base64",
        "content": STANDARD.encode(text)
    })
}

async fn repository(req: Request) -> Result<Json<Value>, StatusCode> {
    let p = req.uri().path();
    let (name, path) = p
        .strip_prefix("/repos/pcl-preview/")
        .map(|v| v.split_at(v.find('/').unwrap_or(v.len())))
        .unwrap_or(("", p));

    if !name.is_empty() && !REPOS.contains(&name) {
        return Err(StatusCode::NOT_FOUND);
    }

    let repos = REPOS.iter().enumerate();
    Ok(Json(match path {
        "/app/installations" => json!([{"id": 1, "suspended_at": null}]),
        "/installation/repositories" => {
            json!({
                "total_count": REPOS.len(),
                "repositories": repos.map(info).collect::<Vec<_>>()
            })
        }
        "/installation" => {
            let build = req
                .headers()
                .get("authorization")
                .and_then(|v| v.to_str().ok())
                .and_then(|s| s.split('.').nth(1))
                .and_then(|s| URL_SAFE_NO_PAD.decode(s).ok())
                .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
                .is_some_and(|v| v["iss"] == "11");

            json!({
                "id": if build { 1 } else { 2 },
                "app_id": if build { 11 } else { 22 },
                "app_slug": if build { "test-build" } else { "test-release" },
                "suspended_at": null,
                "permissions": {
                    "contents": if build { "read" } else { "write" },
                    "actions": "write"
                }
            })
        }
        "/app/installations/1/access_tokens" | "/app/installations/2/access_tokens" => {
            json!({"token": "demo-only"})
        }

        "" => repos
            .into_iter()
            .find(|(_, n)| **n == name)
            .map(info)
            .ok_or(StatusCode::NOT_FOUND)?,
        "/user/71" | "/user" => json!({"id": 71, "login": "preview-owner"}),
        "/collaborators/preview-owner/permission" => json!({
            "permission": "admin",
            "user": {"id": 71}
        }),

        "/branches" => json!([{"name": "main", "protected": true}]),
        "/branches/main" => json!({"protected": true, "commit": {"sha": COMMIT}}),

        "/contents/.apiv3/release.yml" if name != "without-config" => contents(DESCRIPTOR),
        "/contents/metadata.json" => contents(r#"{"version":{"base":"2.15.1","code":524}}"#),

        "/actions/workflows/publish.yml" => {
            json!({"state": "active", "path": ".github/workflows/publish.yml"})
        }
        "/contents/.github/workflows/publish.yml" => contents(
            &json!({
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
            .to_string(),
        ),
        _ => return Err(StatusCode::NOT_FOUND),
    }))
}
