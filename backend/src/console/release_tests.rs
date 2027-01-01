mod capacity;
mod distribution;
mod publication;

use super::tests::{body, console_with, cookie, login, request};
use crate::{
    access,
    config::Config,
    jobs,
    release::{
        self, fixture,
        github::Git,
        model::{Approval, Schedule},
        sha,
    },
    worker::Worker,
};
use axum::{Router, body::Body, http::Request};
use base64::{
    Engine,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use chrono::{DateTime, Utc};
use openssl::{
    ec::{EcGroup, EcKey},
    ecdsa::EcdsaSig,
    hash::MessageDigest,
    nid::Nid,
    pkey::{PKey, Private},
    rsa::Rsa,
    sign::Signer,
};
use serde_json::{Value, json};
use std::sync::Arc;
use tower::ServiceExt;
use uuid::Uuid;

pub(super) fn keys() -> [PKey<Private>; 2] {
    let ml = std::process::Command::new("openssl")
        .args(["genpkey", "-algorithm", "ML-DSA-87"])
        .output()
        .unwrap();
    assert!(ml.status.success(), "Requires OpenSSL 3.5 or later");

    [
        PKey::private_key_from_pem(&ml.stdout).unwrap(),
        PKey::from_rsa(Rsa::generate(4096).unwrap()).unwrap(),
    ]
}

pub(super) fn public(keys: &[PKey<Private>; 2]) -> Value {
    json!(
        keys.iter()
            .enumerate()
            .map(|(n, key)| json!({
                "algorithm": if n == 0 { "ml-dsa-87" } else { "rsa-4096-pss-sha512" },
                "spkiBase64": STANDARD.encode(key.public_key_to_der().unwrap()),
                "tokenDigest": sha(format!("test-{}-{n}", Uuid::new_v4())),
            }))
            .collect::<Vec<_>>()
    )
}

pub(super) fn device() -> PKey<Private> {
    PKey::from_ec_key(
        EcKey::generate(&EcGroup::from_curve_name(Nid::X9_62_PRIME256V1).unwrap()).unwrap(),
    )
    .unwrap()
}

fn sign(key: &PKey<Private>, payload: &str) -> String {
    let sig = Signer::new(MessageDigest::sha256(), key)
        .unwrap()
        .sign_oneshot_to_vec(payload.as_bytes())
        .unwrap();
    let sig = EcdsaSig::from_der(&sig).unwrap();

    STANDARD.encode(
        [
            sig.r().to_vec_padded(32).unwrap(),
            sig.s().to_vec_padded(32).unwrap(),
        ]
        .concat(),
    )
}

pub(super) struct Lab {
    pub app: Router,
    pub worker: Worker,
    pub git: Arc<Git>,
    pub server: fixture::Shared,
    pub project: Uuid,
    pub token: String,
    pub context: Value,
    pub passkey: std::sync::Mutex<webauthn_authenticator_rs::softpasskey::SoftPasskey>,
    pub signing: [PKey<Private>; 2],
    pub signer_tokens: [String; 2],
    pub device: PKey<Private>,
    pub device_id: Uuid,
    pub channel: Uuid,
    pub _root: tempfile::TempDir,
    distribution: Option<distribution::Distribution>,
}

pub(super) fn policy(scheduled: bool) -> Value {
    json!({
        "enabled": true,
        "epoch": 1,
        "policyVersion": 1,
        "lifetimeHours": 48,
        "renewHours": 12,
        "retention": 5,
        "targets": [{
            "platform": "windows",
            "arch": "x64",
            "packageFormat": "portable",
        }],
        "repositories": [],
        "sparkle": false,
        "mirrors": false,
        "github": false,
        "prerelease": false,
        "schedule": if scheduled {
            json!({
                "cron": "0 4 * * *",
                "timezone": "Asia/Shanghai",
                "suffix": "nightly",
            })
        } else {
            Value::Null
        },
    })
}

impl Lab {
    pub async fn new(slug: &str, policy: Value) -> Self {
        let (git, server) = fixture::github().await;
        let (app, db) = console_with(true, Some(git.clone())).await;
        let token = cookie(&login(&app).await);
        let org = access::bootstrap_owner(&db, 71, "test", "Test")
            .await
            .unwrap();

        let project = db
            .get()
            .await
            .unwrap()
            .query_one(
                "INSERT INTO projects (organization_id, slug, locales)
                 VALUES ($1, 'desktop', ARRAY['en-US', 'zh-CN'])
                 RETURNING id",
                &[&org],
            )
            .await
            .unwrap()
            .get(0);
        let root = tempfile::tempdir().unwrap();
        let cfg = Config {
            object_root: Some(root.path().to_path_buf()),
            public_per_minute: 1200,
            ..Default::default()
        };

        let mut worker = Worker::new(db.clone(), cfg.clone()).unwrap();
        worker.git = Some(git.clone());

        Arc::make_mut(&mut worker.config).release = Some(crate::config::ReleaseConfig {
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

        let app = app.merge(release::files::routes(
            db.clone(),
            worker.store.clone(),
            git.clone(),
            &cfg,
        ));

        let passkey = std::sync::Mutex::new(super::tests::enroll(&app, &db, &token).await);
        let mut lab = Lab {
            passkey,
            app,
            worker,
            git,
            server,
            project,
            token,
            context: Value::Null,
            signing: keys(),
            signer_tokens: std::array::from_fn(|_| sha(Uuid::new_v4().as_bytes())),
            device: device(),
            device_id: Uuid::nil(),
            channel: Uuid::nil(),
            _root: root,
            distribution: None,
        };

        let profile = lab
            .post(
                "repositories",
                json!({
                    "repository": fixture::REPO,
                    "branch": "dev",
                    "github": true,
                }),
                200,
            )
            .await;

        lab.change(json!({
            "kind": "bind",
            "profile": profile,
            "revision": 0,
            "projectRevision": lab.get("release-settings").await["revision"],
        }))
        .await;

        let context = lab.get("release-settings").await;

        let channel = context["channels"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["slug"] == slug)
            .unwrap()["id"]
            .as_str()
            .unwrap()
            .parse()
            .unwrap();

        lab.channel = channel;

        lab.change(json!({
            "kind": "policy",
            "channel": channel,
            "revision": 0,
            "policy": policy,
        }))
        .await;

        let mut signers = public(&lab.signing);

        for (n, t) in lab.signer_tokens.iter().enumerate() {
            signers[n]["tokenDigest"] = json!(sha(t))
        }

        lab.change(json!({
            "kind": "keys",
            "channel": channel,
            "epoch": 1,
            "keys": signers,
        }))
        .await;

        lab.device_id = lab
            .change(json!({
                "kind": "device",
                "label": "Browser",
                "spki": STANDARD.encode(lab.device.public_key_to_der().unwrap()),
                "channels": [channel],
            }))
            .await["id"]
            .as_str()
            .unwrap()
            .parse()
            .unwrap();

        if policy["sparkle"] == true
            || policy["repositories"]
                .as_array()
                .is_some_and(|r| !r.is_empty())
        {
            lab.distribution = Some(distribution::Distribution::setup(&lab, &policy).await);
        }

        lab.delegate().await;
        lab.context = lab.get("release-settings").await;

        lab
    }

    pub async fn get(&self, path: &str) -> Value {
        body(
            request(
                &self.app,
                &format!("/control/projects/{}/{path}", self.project),
                &self.token,
                None,
                200,
            )
            .await,
        )
        .await
    }

    pub async fn post(&self, path: &str, mut data: Value, status: u16) -> Value {
        let send = async |data: &Value| {
            let req = Request::post(format!("/control/projects/{}/{path}", self.project))
                .header("content-type", "application/json")
                .header("origin", "http://localhost:3400")
                .header("cookie", &self.token)
                .body(Body::from(data.to_string()))
                .unwrap();

            let result = self.app.clone().oneshot(req).await.unwrap();
            (result.status().as_u16(), body(result).await)
        };

        let (mut observed, mut info) = send(&data).await;
        if info["status"] == "confirm" {
            assert!(
                matches!(path, "release-settings" | "distribution"),
                "Unexpected passkey prompt on {path}"
            );
            data["proof"] = super::tests::confirm(&mut self.passkey.lock().unwrap(), info);
            (observed, info) = send(&data).await;
            assert_ne!(info["status"], "confirm");
        }

        assert_eq!(observed, status, "{path}: {info}");
        info
    }

    pub async fn change(&self, edit: Value) -> Value {
        self.post("release-settings", json!({"edit": edit}), 200)
            .await
    }

    pub async fn proposed(&self, version: &str) -> (Value, Approval, Uuid) {
        let draft = Uuid::new_v4();

        let data = json!({
            "kind": "save",
            "draft": {
                "id": draft,
                "channelId": self.channel,
                "revision": 0,
                "version": version,
                "locales": ["en-US", "zh-CN"],
                "translations": {
                    "en-US": "<summary>Faster startup.</summary>\n\n## Details",
                    "zh-CN": "启动更快了。",
                },
            },
        });

        self.post("drafts", data.clone(), 200).await;
        self.post("drafts", data, 409).await;
        let proposal = self
            .post("proposals", json!({"draft": draft, "revision": 1}), 200)
            .await;
        let raw = proposal["body"].as_str().unwrap();
        let a: Approval = serde_json::from_str(raw).unwrap();

        (
            json!({
                "edit": {
                    "proposal": a.id,
                    "device": self.device_id,
                    "signature": sign(&self.device, raw),
                },
            }),
            a,
            draft,
        )
    }

    pub async fn publish(&self, version: &str) -> Approval {
        let (data, a, _) = self.proposed(version).await;
        let (one, two) = tokio::join!(
            self.post("plans", data.clone(), 200),
            self.post("plans", data, 200)
        );
        assert_eq!(one, two);
        assert_eq!(one["id"], a.id.to_string());

        a
    }

    pub async fn tick(&self) -> String {
        let db = &self.worker.db;

        db.get()
            .await
            .unwrap()
            .execute(
                "UPDATE jobs SET available_at = now() WHERE state IN ('queued', 'retrying')",
                &[],
            )
            .await
            .unwrap();

        let lease = jobs::claim(db, &self.worker.config.worker, self.worker.id)
            .await
            .unwrap()
            .unwrap();
        let kind = lease.kind.clone();
        self.worker.execute(lease).await.unwrap();

        kind
    }

    pub async fn put(
        &self,
        a: &Approval,
        run: i64,
        file: Value,
        content: &[u8],
        status: u16,
    ) -> Value {
        let raw = file.to_string();
        let digest = sha(serde_json::to_vec(a).unwrap());
        let token = self.server.lock().unwrap().token(
            a,
            run,
            &format!("apiv3:v1:{}:{digest}:{}", a.id, sha(&raw)),
        );

        let req = Request::put(format!("/api/v3/automation/plans/{}/files", a.id))
            .header("authorization", format!("Bearer {token}"))
            .header("x-artifact-metadata", URL_SAFE_NO_PAD.encode(&raw))
            .header("content-type", "application/octet-stream")
            .header("content-length", content.len())
            .body(Body::from(content.to_owned()))
            .unwrap();

        let resp = self.app.clone().oneshot(req).await.unwrap();
        let code = resp.status().as_u16();

        let info = if code == 204 {
            Value::Null
        } else {
            body(resp).await
        };

        assert_eq!(code, status, "{info}");

        info
    }

    pub async fn detail(&self, a: &Approval) -> Value {
        self.get(&format!("plans/{}", a.id)).await
    }
}

pub(super) fn exe(data: &[u8]) -> Value {
    json!({
        "name": "Desktop.exe",
        "bytes": data.len(),
        "sha256": sha(data),
        "publish": false,
        "target": {
            "platform": "windows",
            "arch": "x64",
            "packageFormat": "portable",
            "format": "single_file",
        },
    })
}

#[tokio::test]
#[ignore = "PostgreSQL"]
async fn release_list_paginates_equal_timestamps_and_uses_latest_operation() {
    let lab = Lab::new("stable", policy(false)).await;
    let published = lab.publish("2.15.2").await;
    let db = lab.worker.db.get().await.unwrap();
    db.execute("INSERT INTO release_drafts
        (id,project_id,channel_id,version,translations,creator,created_at)
        SELECT gen_random_uuid(),p.project_id,p.channel_id,'draft-'||n,'{}',p.approved_by,p.created_at
        FROM release_plans p CROSS JOIN generate_series(1,4) n WHERE p.id=$1", &[&published.id]).await.unwrap();
    let all = lab.get("plans").await;
    let rows = all["items"].as_array().unwrap();
    assert_eq!(rows.len(), 5);
    assert_eq!(rows[0]["kind"], "draft");
    assert_eq!(rows[4]["kind"], "plan");

    let first = lab.get("plans?limit=2").await;
    assert_eq!(first["items"], json!(&rows[..2]));
    assert!(first["previousCursor"].is_null());
    let cursor = first["nextCursor"].as_str().unwrap();
    let page = lab.get(&format!("plans?limit=2&cursor={cursor}")).await;
    assert_eq!(page["items"], json!(&rows[2..4]));
    let prev = page["previousCursor"].as_str().unwrap();
    assert_eq!(
        lab.get(&format!("plans?limit=2&cursor={prev}")).await["items"],
        first["items"]
    );

    db.execute(
        "DELETE FROM release_drafts WHERE id=$1",
        &[&serde_json::from_value::<Uuid>(rows[1]["id"].clone()).unwrap()],
    )
    .await
    .unwrap();
    db.execute(
        "INSERT INTO release_drafts(id,project_id,channel_id,version,translations,creator)
        SELECT gen_random_uuid(),project_id,channel_id,'next','{}',approved_by
        FROM release_plans WHERE id=$1",
        &[&published.id],
    )
    .await
    .unwrap();
    let next = lab.get(&format!("plans?limit=2&cursor={cursor}")).await;
    assert_eq!(next["items"], page["items"]);
    request(
        &lab.app,
        &format!(
            "/control/projects/{}/plans?limit=2&scope=plans&cursor={cursor}",
            lab.project
        ),
        &lab.token,
        None,
        400,
    )
    .await;

    let filtered = lab.get("plans?state=published").await;
    assert_eq!(filtered["items"], json!([]));
    assert_eq!(filtered["hasActive"], true);
    assert_eq!(lab.get("plans?q=unrelated").await["hasActive"], false);
    assert_eq!(
        lab.get(&format!("plans?channel={}", Uuid::new_v4())).await["hasActive"],
        false
    );
    let query = format!("plans?scope=plans&limit=4&channel={}", lab.channel);
    assert_eq!(lab.get(&query).await["items"], json!(&rows[4..]));
    assert_eq!(
        lab.get(&format!("{query}&q=15.2")).await["items"],
        json!(&rows[4..])
    );
    assert_eq!(lab.get("plans?q=2.15.%25").await["items"], json!([]));
    assert_eq!(
        lab.get("plans?state=processing").await["items"],
        json!(&rows[4..])
    );
    db.execute(
        "UPDATE release_plans SET state='published' WHERE id=$1",
        &[&published.id],
    )
    .await
    .unwrap();
    db.execute("INSERT INTO release_plans
        (id,project_id,channel_id,release_id,action,state,approval,policy_revision,source_revision,config,commit_sha,scheduled,repository_id)
        SELECT gen_random_uuid(),project_id,channel_id,release_id,'pause','uncertain',approval,1,1,config,commit_sha,false,repository_id
        FROM release_plans WHERE id=$1", &[&published.id]).await.unwrap();
    assert_eq!(
        lab.get("plans?state=failed").await["items"][0]["operation"],
        "pause"
    );
    assert_eq!(lab.get("plans?state=published").await["items"], json!([]));
    assert_eq!(lab.get("plans").await["hasActive"], false);
    let sha = rows[4]["commit"].as_str().unwrap();
    assert_eq!(
        lab.get(&format!("plans?q={sha}")).await["items"][0]["id"],
        json!(published.id)
    );
    db.execute("UPDATE memberships SET role='viewer' WHERE identity_id=(SELECT id FROM identities WHERE github_id=71)",&[]).await.unwrap();
    let visible = lab.get("plans").await;
    assert_eq!(visible["items"].as_array().unwrap().len(), 1);
    assert_eq!(visible["items"][0]["commit"], "");
    assert_eq!(lab.get(&format!("plans?q={sha}")).await["items"], json!([]));
    request(
        &lab.app,
        &format!(
            "/control/projects/{}/plans?limit=2&cursor={cursor}",
            lab.project
        ),
        &lab.token,
        None,
        400,
    )
    .await;
}

#[tokio::test]
#[ignore = "PostgreSQL"]
async fn release_build_lost_dispatch_receipt_verified_uploads_and_retry() {
    let lab = Lab::new("stable", policy(false)).await;
    let a = lab.publish("2.15.2").await;
    assert_eq!(a.version_code, 525);
    let list = lab.get("plans").await;
    assert_eq!(list["items"].as_array().unwrap().len(), 1);
    assert_eq!(list["items"][0]["kind"], "plan");
    assert_eq!(list["items"][0]["id"], json!(a.id));

    lab.server.lock().unwrap().lose_dispatch = true;
    lab.tick().await;

    let plan = lab.detail(&a).await;
    assert_eq!(plan["state"], "dispatching", "{plan}");

    let content = b"MZfake";
    let metadata = exe(content);
    let pending = lab.put(&a, 1001, metadata.clone(), content, 503).await;
    assert_eq!(pending["code"], "RUN_RECOVERY_PENDING");

    lab.tick().await;
    assert_eq!(lab.server.lock().unwrap().inputs.len(), 1);
    assert_eq!(lab.detail(&a).await["run"], 1001);

    lab.put(&a, 1001, metadata.clone(), content, 204).await;
    lab.server.lock().unwrap().complete(1001, false);
    lab.tick().await;

    let plan = lab.detail(&a).await;
    assert_eq!(plan["state"], "failed");

    let data = json!({
        "edit": {
            "id": a.id,
            "revision": plan["revision"],
            "action": "retry",
        },
    });

    lab.post(&format!("plans/{}", a.id), data, 200).await;
    lab.tick().await;
    assert_eq!(lab.detail(&a).await["run"], 1002);

    lab.put(&a, 1001, metadata.clone(), content, 409).await;
    lab.put(&a, 1002, metadata.clone(), b"broken", 422).await;
    lab.put(&a, 1002, metadata.clone(), content, 204).await;
    lab.put(&a, 1002, metadata.clone(), content, 204).await;

    let mut changed = metadata;
    changed["name"] = json!("other.exe");
    lab.put(&a, 1002, changed, content, 409).await;
    lab.server.lock().unwrap().complete(1002, true);
    lab.tick().await;

    let plan = lab.detail(&a).await;
    assert_eq!(plan["state"], "preparing", "{plan}");
    assert_eq!(plan["files"].as_array().unwrap().len(), 1);

    let r = lab
        .worker
        .db
        .get()
        .await
        .unwrap()
        .query_one(
            "SELECT (SELECT count(*) FROM storage_objects),
                    (SELECT count(*) FROM channel_heads),
                    (SELECT count(*) FROM release_plans)",
            &[],
        )
        .await
        .unwrap();

    assert_eq!(
        (r.get::<_, i64>(0), r.get::<_, i64>(1), r.get::<_, i64>(2)),
        (1, 0, 1)
    );
}

#[tokio::test]
#[ignore = "PostgreSQL"]
async fn release_stale_draft_wrong_device_and_revocation() {
    let lab = Lab::new("beta", policy(false)).await;
    let (data, _, draft) = lab.proposed("2.15.2-beta.1").await;
    let mut wrong = data.clone();
    wrong["edit"]["signature"] = json!(STANDARD.encode([0u8; 64]));
    lab.post("plans", wrong, 403).await;
    let mut edit = lab.get(&format!("drafts/{draft}")).await;
    edit["version"] = json!("2.15.2-beta.2");
    lab.post("drafts", json!({"kind": "save", "draft": edit}), 200)
        .await;
    lab.post("plans", data, 409).await;
    let a = lab.publish("2.15.2-beta.3").await;

    let mut conn = lab.worker.db.get().await.unwrap();

    let identity_id = conn
        .query_one(
            "INSERT INTO identities (github_id, login) VALUES (72, 'second') RETURNING id",
            &[],
        )
        .await
        .unwrap()
        .get(0);

    let id = conn
        .query_one(
            "INSERT INTO sessions (identity_id) VALUES ($1) RETURNING id",
            &[&identity_id],
        )
        .await
        .unwrap()
        .get(0);

    let owner = crate::identity::Session {
        id,
        identity_id,
        login: "second".into(),
        github_id: 72,
    };

    let org = access::bootstrap_owner(&lab.worker.db, 72, "test", "Test")
        .await
        .unwrap();

    let approver = conn
        .query_one("SELECT id FROM identities WHERE github_id = 71", &[])
        .await
        .unwrap()
        .get(0);

    for role in [access::Role::Editor, access::Role::Owner] {
        let tx = conn.transaction().await.unwrap();
        let version = access::require(&tx, &owner, org, access::Role::Owner)
            .await
            .unwrap()
            .policy_version;

        access::manage(&tx, &owner, org, version)
            .await
            .unwrap()
            .set_member(approver, Some(role), false)
            .await
            .unwrap();

        tx.commit().await.unwrap();
    }

    lab.tick().await;
    assert!(lab.server.lock().unwrap().inputs.is_empty());
    assert_eq!(lab.detail(&a).await["error"], "APPROVAL_REVOKED");
}

#[test]
fn daylight_saving_skips_missing_local_time_and_deduplicates_repeated_hour() {
    let mut s = Schedule {
        cron: "30 2 * * *".into(),
        timezone: "America/New_York".into(),
        suffix: "nightly".into(),
    };

    let next = s.next("2026-03-08T05:00:00Z".parse().unwrap()).unwrap();
    assert_eq!(
        next,
        "2026-03-09T06:30:00Z".parse::<DateTime<Utc>>().unwrap()
    );
    s.cron = "30 1 * * *".into();
    assert_eq!(
        s.slot("2026-11-01T05:30:00Z".parse().unwrap()).unwrap(),
        s.slot("2026-11-01T06:30:00Z".parse().unwrap()).unwrap()
    );
}

#[tokio::test]
#[ignore = "PostgreSQL"]
async fn release_nightly_same_sha_dedup_and_new_sha() {
    let lab = Lab::new("nightly", policy(true)).await;
    let db = &lab.worker.db;
    let cfg = &lab.worker.config.worker;
    let at = Utc::now() + chrono::TimeDelta::days(1);
    assert_eq!(release::plans::due(db, cfg, at).await.unwrap(), 1);
    assert_eq!(release::plans::due(db, cfg, at).await.unwrap(), 0);
    assert_eq!(lab.tick().await, "nightly");

    let row = db
        .get()
        .await
        .unwrap()
        .query_one("SELECT approval FROM release_plans", &[])
        .await
        .unwrap();
    let a = release::approval(row.get(0)).unwrap();
    assert_eq!(a.version, "2.15.1-nightly.0123456789ab");
    assert_eq!(a.version_code, 524);
    assert!(!a.snapshot.policy.github);

    lab.tick().await;

    let plan = lab.detail(&a).await;

    let edit = json!({
        "edit": {
            "id": a.id,
            "revision": plan["revision"],
            "action": "cancel",
        },
    });

    lab.post(&format!("plans/{}", a.id), edit, 200).await;
    lab.tick().await;
    release::plans::due(db, cfg, at + chrono::TimeDelta::days(1))
        .await
        .unwrap();
    lab.tick().await;
    assert_eq!(lab.get("plans").await["items"].as_array().unwrap().len(), 1);

    lab.server.lock().unwrap().head = "0123456789abffffffffffffffffffffffffffff".into();
    release::plans::due(db, cfg, at + chrono::TimeDelta::days(2))
        .await
        .unwrap();
    lab.tick().await;
    assert_eq!(lab.get("plans").await["items"].as_array().unwrap().len(), 2);
}

pub(super) fn matrix() -> Value {
    let mut targets = Vec::new();

    for (platform, format) in [
        ("windows", "portable"),
        ("linux", "tar-gz"),
        ("macos", "macos-app"),
    ] {
        for arch in ["x64", "arm64"] {
            targets.push(json!({
                "platform": platform,
                "arch": arch,
                "packageFormat": format,
            }));
        }
    }

    json!(targets)
}

impl Lab {
    pub async fn actions(&self, a: &Approval, run: i64, extra: Router, recover: bool) {
        use axum::{Json, extract::Query, routing::get};
        use std::{collections::HashMap, path::Path, time::Duration};
        let inputs = self.server.lock().unwrap().inputs.last().unwrap().clone();
        let server = self.server.clone();
        let approval = a.clone();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let notify = Arc::new(tokio::sync::Notify::new());
        let observed = notify.clone();

        let app = self
            .app
            .clone()
            .merge(extra)
            .route(
                "/oidc",
                get(move |Query(q): Query<HashMap<String, String>>| {
                    let token = server.lock().unwrap().token(&approval, run, &q["audience"]);
                    async move { Json(json!({"value": token})) }
                }),
            )
            .layer(axum::middleware::from_fn(
                move |req: axum::extract::Request, next: axum::middleware::Next| {
                    let signal = notify.clone();

                    async move {
                        let result = next.run(req).await;
                        if result.status() == 503 {
                            signal.notify_one()
                        }
                        result
                    }
                },
            ));
        let task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let temp = tempfile::tempdir().unwrap();
        let mut command = tokio::process::Command::new("node");

        command
            .arg(Path::new("interop/actions.ts").canonicalize().unwrap())
            .current_dir(temp.path())
            .kill_on_drop(true)
            .env_clear()
            .env("PATH", std::env::var("PATH").unwrap())
            .env(
                "LD_LIBRARY_PATH",
                std::env::var("LD_LIBRARY_PATH").unwrap_or_default(),
            )
            .env(
                "APIV3_ARCHIVE_KEY",
                a.snapshot
                    .delivery
                    .key("archive")
                    .map(|k| k.material.as_str())
                    .unwrap_or_default(),
            )
            .env("APIV3_TEST_RUN", run.to_string())
            .env("WORKFLOW_INPUTS", inputs.to_string())
            .env("API_TEST_ORIGIN", base);

        let child = command.output();
        tokio::pin!(child);

        let output = tokio::time::timeout(Duration::from_secs(180), async {
            if recover {
                tokio::select! {
                    _ = observed.notified() => {
                        self.tick().await;
                    }
                    out = &mut child => panic!("Expected 503 and retry, got {:?}", out)
                }
            }

            child.await.unwrap()
        })
        .await
        .unwrap();

        task.abort();

        assert!(
            output.status.success(),
            "{}\n{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
    }
}

#[tokio::test]
#[ignore = "PostgreSQL and Node.js"]
async fn release_actions() {
    let mut p = policy(false);
    p["targets"] = matrix();
    p["github"] = json!(true);

    let lab = Lab::new("stable", p).await;
    let a = lab.publish("2.15.2").await;
    lab.git
        .verify_workflows(&a.snapshot.source, &a.commit)
        .await
        .unwrap();

    lab.server.lock().unwrap().lose_dispatch = true;
    lab.tick().await;
    lab.actions(&a, 1001, Router::new(), true).await;

    lab.server.lock().unwrap().complete(1001, true);
    lab.tick().await;

    let plan = lab.detail(&a).await;
    assert_eq!(plan["state"], "preparing", "{plan}");
    let assets = a.snapshot.policy.targets.len() + 2;
    assert_eq!(plan["files"].as_array().unwrap().len(), assets * 2);
    assert_eq!(lab.server.lock().unwrap().inputs.len(), 1);
}

#[tokio::test]
#[ignore = "PostgreSQL"]
async fn lost_final_lease_is_reconciled_without_a_second_dispatch() {
    let lab = Lab::new("stable", policy(false)).await;
    let a = lab.publish("2.15.2").await;

    lab.server.lock().unwrap().lose_dispatch = true;
    lab.tick().await;

    let db = &lab.worker.db;

    let conn = db.get().await.unwrap();

    conn.execute(
        "UPDATE jobs
         SET available_at = now(), attempt = max_attempts - 1
         WHERE state = 'retrying'",
        &[],
    )
    .await
    .unwrap();

    let lease = jobs::claim(db, &lab.worker.config.worker, lab.worker.id)
        .await
        .unwrap()
        .unwrap();

    conn.execute(
        "UPDATE jobs SET lease_until = now() - interval '1 second' WHERE id = $1",
        &[&lease.id],
    )
    .await
    .unwrap();

    assert_eq!(jobs::recover(&**conn).await.unwrap(), 1);

    let plan = lab.detail(&a).await;
    assert_eq!(plan["state"], "uncertain");
    assert_eq!(plan["stage"], "dispatching");
    assert_eq!(plan["error"], "LEASE_EXPIRED");

    let mut edit = json!({
        "edit": {
            "id": a.id,
            "revision": plan["revision"],
            "action": "retry",
        },
    });

    lab.post(&format!("plans/{}", a.id), edit.clone(), 409)
        .await;
    edit["edit"]["action"] = json!("recover");
    lab.post(&format!("plans/{}", a.id), edit, 200).await;
    lab.tick().await;
    assert_eq!(lab.detail(&a).await["run"], 1001);
    assert_eq!(lab.server.lock().unwrap().inputs.len(), 1);
    assert!(lease.finish(&**conn, jobs::Outcome::Done).await.is_err());
}

#[tokio::test]
#[ignore = "PostgreSQL and Node.js"]
async fn release_actions_beta_and_scheduled() {
    for scheduled in [false, true] {
        let mut config = policy(scheduled);
        config["targets"] = matrix();

        let lab = Lab::new(if scheduled { "nightly" } else { "beta" }, config).await;

        let a = if scheduled {
            let db = &lab.worker.db;

            release::plans::due(
                db,
                &lab.worker.config.worker,
                Utc::now() + chrono::TimeDelta::days(1),
            )
            .await
            .unwrap();

            lab.tick().await;

            let row = db
                .get()
                .await
                .unwrap()
                .query_one("SELECT approval FROM release_plans", &[])
                .await
                .unwrap();
            let a = release::approval(row.get(0)).unwrap();
            assert_eq!(a.version_code, a.snapshot.source.baseline.code);

            a
        } else {
            lab.publish("2.15.2-beta.2").await
        };

        lab.tick().await;
        lab.actions(&a, 1001, Router::new(), false).await;

        lab.server.lock().unwrap().complete(1001, true);
        lab.tick().await;

        let plan = lab.detail(&a).await;
        assert_eq!(plan["state"], "preparing");
        assert_eq!(plan["files"].as_array().unwrap().len(), 6);
        assert!(lab.server.lock().unwrap().releases.is_empty());
    }
}

pub(crate) fn keyset(keys: &[PKey<Private>; 2]) -> [crate::dsse::Key; 2] {
    use crate::dsse::*;

    keys.each_ref().map(|key| {
        let der = key.public_key_to_der().unwrap();

        Key {
            algorithm: if key.is_a(openssl::pkey::KeyType::RSA) {
                Algorithm::Rsa4096
            } else {
                Algorithm::MlDsa87
            },
            keyid: sha(&der),
            spki_base64: STANDARD.encode(der),
        }
    })
}

pub(crate) fn roots() -> &'static [PKey<Private>; 2] {
    static ROOTS: std::sync::OnceLock<[PKey<Private>; 2]> = std::sync::OnceLock::new();
    ROOTS.get_or_init(keys)
}

pub(crate) fn envelope(
    keys: &[PKey<Private>; 2],
    kind: &str,
    payload: &[u8],
) -> crate::dsse::Envelope {
    use crate::dsse::*;
    let public = keyset(keys);
    let message = pae(kind, payload).unwrap();
    let signatures = std::array::from_fn(|i| Signature {
        keyid: public[i].keyid.clone(),
        sig: STANDARD.encode(sign(&keys[i], &message)),
    });

    Envelope::seal(kind, payload, signatures, &public).unwrap()
}

impl Lab {
    pub(super) async fn policy_file(&self) -> Value {
        self.post(
            "delegation",
            json!({"expiresAt": Utc::now() + chrono::TimeDelta::days(45)}),
            200,
        )
        .await
    }

    pub(super) fn registration(file: &Value) -> Value {
        let roots = roots();
        let public = keyset(roots);
        let delegation = envelope(
            roots,
            crate::dsse::DELEGATION,
            &serde_json::to_vec(file).unwrap(),
        );

        json!({
            "kind": "delegation",
            "registration": {
                "fingerprints": public.each_ref().map(|k| &k.keyid),
                "bundle": {"roots": public, "delegation": delegation},
            },
        })
    }

    pub(super) async fn delegate(&self) {
        self.change(Self::registration(&self.policy_file().await))
            .await;
    }
}

#[tokio::test]
#[ignore = "PostgreSQL"]
async fn delegation_compare_scope_roots_and_revision() {
    let lab = Lab::new("stable", policy(false)).await;
    let mut payload = lab.policy_file().await;
    assert_eq!(payload["revision"], 2);

    let data = Lab::registration(&payload);
    let dir = lab._root.path();
    let path = |name: &str| dir.join(name).to_str().unwrap().to_owned();
    let [policy, roots, first, second, bundle] =
        ["policies", "roots", "first", "second", "bundle"].map(path);
    let sigs = &data["registration"]["bundle"]["delegation"]["signatures"];

    for (target, value) in [
        (&policy, &payload),
        (&roots, &data["registration"]["bundle"]["roots"]),
        (&first, &sigs[0]),
        (&second, &sigs[1]),
    ] {
        std::fs::write(target, serde_json::to_vec(value).unwrap()).unwrap();
    }

    let root = crate::signer::device::root;

    assert!(
        root(&["combine", &policy, &roots, &first, &first, &bundle])
            .await
            .is_err()
    );

    root(&["combine", &policy, &roots, &first, &second, &bundle])
        .await
        .unwrap();
    root(&["verify", &policy, &roots, &bundle]).await.unwrap();
    let combined: Value = crate::signer::device::json(bundle.as_ref()).unwrap();
    assert_eq!(combined, data["registration"]["bundle"]);

    std::fs::write(&policy, serde_json::to_vec_pretty(&payload).unwrap()).unwrap();
    assert!(root(&["verify", &policy, &roots, &bundle]).await.is_err());

    let mut incorrect = data.clone();
    incorrect["registration"]["fingerprints"][0] = json!(sha("wrong"));
    lab.post("release-settings", json!({"edit": incorrect}), 409)
        .await;
    payload["policies"][0]["channel"] = json!("beta");

    lab.post(
        "release-settings",
        json!({"edit": Lab::registration(&payload)}),
        409,
    )
    .await;

    lab.change(data.clone()).await;
    lab.post("release-settings", json!({"edit": data}), 409)
        .await;
    assert_eq!(lab.get("release-settings").await["trust"]["revision"], 2);
}

#[tokio::test]
#[ignore = "PostgreSQL"]
async fn inactive_draft_locales_survive_edits_but_stay_out_of_approvals() {
    let lab = Lab::new("beta", policy(false)).await;
    let (_, _, draft) = lab.proposed("2.15.2-beta.1").await;
    let path = format!("drafts/{draft}");
    let original = lab.get(&path).await;
    for locale in ["zh-CN", "en-US"] {
        let usage = lab
            .get(&format!("settings/locale-usage?locale={locale}"))
            .await;
        assert_eq!(usage["drafts"][0]["id"], json!(draft));
        assert_eq!(usage["draftCount"], 1);
    }

    let change = async |locales: Value| {
        let revision = lab.get("summary").await["revision"].clone();

        lab.post(
            "settings",
            json!({
                "revision": revision,
                "edit": {
                    "kind": "locales",
                    "default_locale": "en-US",
                    "locales": locales,
                },
            }),
            200,
        )
        .await;
    };

    change(json!(["en-US"])).await;
    lab.post("drafts", json!({"kind": "save", "draft": original}), 409)
        .await;
    let mut edit = lab.get(&path).await;
    assert!(edit["translations"].get("zh-CN").is_none());

    edit["version"] = json!("2.15.2-beta.2");
    lab.post("drafts", json!({"kind": "save", "draft": edit}), 200)
        .await;
    let proposal = lab
        .post("proposals", json!({"draft": draft, "revision": 2}), 200)
        .await;
    let a: Approval = serde_json::from_str(proposal["body"].as_str().unwrap()).unwrap();
    assert_eq!(json!(a.translations), edit["translations"]);

    change(json!(["en-US", "zh-CN"])).await;
    let reopened = lab.get(&path).await;
    assert_eq!(reopened["translations"], original["translations"]);
    assert_eq!(reopened["version"], edit["version"]);
}
