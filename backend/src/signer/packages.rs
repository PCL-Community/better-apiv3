use super::{
    archive,
    card::Card,
    device::{self, Hardware},
    ledger::{Entry, Ledger},
    origin::Origin,
    poll::{self, Device, Remote},
    verify::{self, Scope},
};
use crate::{
    publication::{
        linux,
        package::{Grant, Report, Request},
    },
    release::{files, github, sha},
};
use anyhow::{Context, Result, ensure};
use axum::{
    Json, Router,
    body::{Body, Bytes, to_bytes},
    extract::State,
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::post,
};
use base64::{Engine, engine::general_purpose::STANDARD};
use chrono::Utc;
use secrecy::ExposeSecret;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    net::SocketAddr,
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};
use tokio::{
    fs,
    sync::{Mutex, Semaphore},
};
use uuid::Uuid;

pub enum PackageDevice {
    Archive(Device),
    Rpm(Card),
}

pub struct Identity {
    pub key_id: String,
    pub remote: Remote,
    pub ledger: Mutex<Ledger>,
    pub device: PackageDevice,
}

pub struct Server {
    pub scopes: Vec<Scope>,
    pub origin: Origin,
    pub identities: Vec<Identity>,
    pub slots: Semaphore,
}

impl Server {
    pub fn routes(self) -> Router {
        Router::new()
            .route("/sign-package", post(sign))
            .with_state(Arc::new(self))
    }
}

async fn sign(State(server): State<Arc<Server>>, headers: HeaderMap, body: Body) -> Response {
    let Ok(_slot) = server.slots.try_acquire() else {
        return StatusCode::TOO_MANY_REQUESTS.into_response();
    };
    match tokio::time::timeout(Duration::from_secs(850), serve(&server, headers, body)).await {
        Ok(Ok(Some(result))) => (
            [
                (header::CONTENT_TYPE, "application/octet-stream"),
                (header::CACHE_CONTROL, "no-store"),
            ],
            result,
        )
            .into_response(),
        Ok(Ok(None)) => (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({"code": "RUN_RECOVERY_PENDING"})),
        )
            .into_response(),
        Ok(Err(e)) => {
            eprintln!("Package signer rejected request: {e}");
            StatusCode::FORBIDDEN.into_response()
        }
        Err(_) => StatusCode::GATEWAY_TIMEOUT.into_response(),
    }
}

async fn serve(s: &Server, headers: HeaderMap, body: Body) -> Result<Option<Vec<u8>>> {
    let (token, metadata, length) = files::metadata(&headers)?;
    let r: Request = serde_json::from_slice(&metadata)?;
    ensure!(
        length == r.bytes && (4..=512 << 20).contains(&length),
        "Package size mismatch"
    );

    let scope = s
        .scopes
        .iter()
        .find(|p| p.authority.channel == r.channel)
        .context("Unknown release channel")?;
    scope.validate()?;

    let public = scope.delivery.key(r.usage()?)?;
    let signer = s
        .identities
        .iter()
        .find(|p| p.key_id == public.key_id)
        .context("Missing package identity")?;
    let digest = sha(&metadata);
    let audience = format!("apiv3:package:v1:{digest}");
    let claims = github::live(&s.origin.keys().await?, token, &audience)?;
    let run_id = claims.run()?;
    let path = format!("packages/{}/{run_id}", r.plan);
    let res = signer.remote.request(&path).send().await?;

    if res.status() == 503 {
        let data: Value = serde_json::from_slice(&github::limited(res, 8192).await?)?;
        ensure!(
            data["code"] == "RUN_RECOVERY_PENDING",
            "Build service unavailable"
        );

        return Ok(None);
    }

    let Grant {
        authorization: auth,
        delegation,
    }: Grant = serde_json::from_slice(&github::limited(res.error_for_status()?, 32 << 20).await?)?;
    scope.delegation(&delegation)?;

    let (a, approval) = scope.approve(&auth, false)?;
    ensure!(auth.run_id == run_id, "Run does not match approved plan");
    claims.verify(&a, &audience)?;
    r.check(&a, &approval)?;

    s.origin.workflow(&a, &auth, false).await?;
    scope.scheduled(&s.origin, &auth, &a).await?;
    let input = to_bytes(body, length as usize).await?;

    ensure!(
        input.len() == length as usize && sha(&input) == r.sha256,
        "Unexpected package content"
    );

    let run = s.origin.workflow(&a, &auth, false).await?;
    let file = tempfile::tempdir()?;
    let rpm = file.path().join("package.rpm");
    let data = input.clone();

    match &signer.device {
        PackageDevice::Archive(_) => {
            ensure!(r.kind == "sparkle", "Wrong signer type");

            let deployment = a.snapshot.delivery.clone();
            let version = r.version.clone();
            let arch = r.arch.clone();
            let build = r
                .sparkle_version
                .clone()
                .context("Missing archive version")?;

            tokio::task::spawn_blocking(move || {
                archive::check(&data, &deployment, &version, &build, &arch)
            })
            .await??;
        }
        PackageDevice::Rpm(card) => {
            ensure!(
                r.kind == "rpm" && card.fingerprint == public.fingerprint()?,
                "Wrong package signing identity"
            );

            fs::write(&rpm, &input).await?;
            linux::rpm(&rpm, &a, &r.arch, run.run_number).await?;
        }
    }

    let mut ledger = signer.ledger.lock().await;
    let scope_id = format!("{}:{}:{}", a.id, r.kind, r.arch);
    let task = Uuid::from_bytes(
        hex::decode(&sha(format!("{scope_id}:{}", auth.attempt))[..32])?
            .try_into()
            .unwrap(),
    );

    let entry = Entry {
        id: task,
        series: &scope_id,
        sequence: i64::from(auth.attempt),
        kind: &r.kind,
        release: a.id,
        commit: &a.commit,
        authorization: &approval,
        digest: &digest,
        scheduled: a.scheduled(),
    };

    let res = signer
        .remote
        .request(&path)
        .send()
        .await?
        .error_for_status()?;

    let Grant {
        authorization: confirmed,
        delegation: current,
    }: Grant = serde_json::from_slice(&github::limited(res, 32 << 20).await?)?;
    let file = scope.delegation(&current)?;

    ensure!(
        current.payload_digest()? == delegation.payload_digest()?,
        "Delegation changed during upload"
    );

    ledger.delegation(a.project_id, file.revision, &current.payload_digest()?)?;
    ensure!(
        confirmed.approval == auth.approval
            && confirmed.run_id == run_id
            && confirmed.attempt == auth.attempt
            && a.expires_at > Utc::now(),
        "Approval changed during upload"
    );

    let output = if let Some(saved) = ledger.reserve(&entry)? {
        saved
    } else {
        ledger.begin(task)?;
        let result = signer.sign(&input, &rpm, &a.snapshot.delivery).await?;
        ledger.store(task, &digest, &result)?;
        result
    };

    let archive = r.kind == "sparkle";
    let signed = if archive {
        r.sha256.clone()
    } else {
        sha(&output)
    };

    let report = Report {
        request: r,
        request_digest: digest,
        signed_digest: signed.clone(),
        signature: archive.then(|| STANDARD.encode(&output)),
        attempt: auth.attempt,
    };
    ledger.submit(task)?;

    let reply = signer
        .remote
        .client
        .post(format!(
            "{}/internal/signing/{path}",
            signer.remote.base_url
        ))
        .bearer_auth(signer.remote.token.expose_secret())
        .json(&report)
        .send()
        .await?
        .error_for_status()?;

    let checked: Value = serde_json::from_slice(&github::limited(reply, 8192).await?)?;
    ensure!(checked["digest"] == signed, "Unexpected package receipt");
    ledger.acknowledge(task, &sha(&output))?;

    Ok(Some(output))
}

impl Identity {
    async fn sign(
        &self,
        input: &Bytes,
        path: &Path,
        config: &crate::publication::delivery::Delivery,
    ) -> Result<Vec<u8>> {
        match &self.device {
            PackageDevice::Archive(d) => {
                let sig = d.sign("sparkle-ed25519", input).await?;
                archive::verify(input, &sig, &config.key("archive")?.material)?;
                Ok(sig)
            }
            PackageDevice::Rpm(card) => {
                card.rpm(path).await?;
                linux::verify_rpm(path, config).await?;
                let bytes = fs::read(path).await?;

                ensure!(
                    (input.len()..=input.len() + (1 << 20)).contains(&bytes.len()),
                    "Invalid signed RPM size"
                );

                Ok(bytes)
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Config {
    listen: SocketAddr,
    base_url: String,
    github_token_file: PathBuf,
    scopes: Vec<PathBuf>,
    identities: Vec<Binding>,
    concurrency: usize,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Binding {
    token_file: PathBuf,
    ledger: PathBuf,
    key_id: String,
    device: Option<Hardware>,
    gnupg_home: Option<PathBuf>,
}

pub async fn command(args: &[&str]) -> Result<()> {
    let [op, path, rest @ ..] = args else {
        anyhow::bail!("Expected apiv3-package-signer init|run|inspect|backup|abandon CONFIG")
    };
    let config: Config = device::yaml(path.as_ref())?;
    verify::origin(&config.base_url)?;

    ensure!(
        (1..=8).contains(&config.concurrency)
            && !config.scopes.is_empty()
            && !config.identities.is_empty(),
        "Invalid package server configuration"
    );

    let mut scopes: Vec<Scope> = vec![];
    for file in config.scopes {
        let scope: Scope = device::yaml(&file)?;
        if matches!(*op, "init" | "run") {
            scope.validate()?;
        }

        ensure!(
            scopes
                .iter()
                .all(|s| s.authority.project_id == scope.authority.project_id
                    && s.authority.channel != scope.authority.channel),
            "One project and one policy per channel required"
        );

        scopes.push(scope);
    }

    let series = format!("package:{}", scopes[0].authority.project_id);
    if !matches!(*op, "run" | "init") {
        let [id, params @ ..] = rest else {
            anyhow::bail!("Specify a signing key ID")
        };
        let identity = config
            .identities
            .iter()
            .find(|b| b.key_id == *id)
            .context("Unknown signing key")?;

        return poll::admin(
            &Ledger::open(&identity.ledger, id, &series, false)?,
            op,
            params,
        );
    }

    ensure!(rest.is_empty(), "Unexpected argument");

    let mut bindings = vec![];
    let mut ids = std::collections::HashSet::new();
    let mut ledgers = std::collections::HashSet::new();
    let client = poll::client()?;
    let origin = Origin::new(client.clone(), poll::secret(&config.github_token_file)?);

    for binding in config.identities {
        let key_id = binding.key_id;
        let key = scopes
            .iter()
            .flat_map(|s| s.delivery.keys.iter())
            .find(|k| k.key_id == key_id)
            .context("Signer key not in scope")?;

        ensure!(
            ids.insert(key_id.clone()) && ledgers.insert(binding.ledger.clone()),
            "Duplicate package signer or ledger"
        );

        if *op == "init" {
            ensure!(!binding.ledger.try_exists()?, "Ledger already exists");
        }

        let device = match (key.usage.as_str(), binding.device, binding.gnupg_home) {
            ("archive", Some(h), None) => {
                h.check()?;
                PackageDevice::Archive(Device::Hardware(h))
            }
            ("rpm-package", None, Some(home)) => {
                let card = Card::new(home, key.fingerprint()?.into());
                card.check().await?;
                PackageDevice::Rpm(card)
            }
            _ => anyhow::bail!("Unexpected package signer type"),
        };

        let remote = Remote {
            client: client.clone(),
            base_url: config.base_url.clone(),
            token: poll::secret(&binding.token_file)?,
        };
        bindings.push((key_id, device, remote, binding.ledger));
    }

    let mut identities = Vec::with_capacity(bindings.len());
    for (key_id, device, remote, path) in bindings {
        let ledger = Ledger::open(&path, &key_id, &series, *op == "init")?;
        identities.push(Identity {
            key_id,
            device,
            ledger: Mutex::new(ledger),
            remote,
        });
    }

    if *op == "init" {
        return Ok(());
    }
    ensure!(*op == "run", "Unknown signing key");

    let app = Server {
        scopes,
        origin,
        identities,
        slots: Semaphore::new(config.concurrency),
    }
    .routes();
    let listener = tokio::net::TcpListener::bind(config.listen).await?;

    axum::serve(listener, app)
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await?;

    Ok(())
}
