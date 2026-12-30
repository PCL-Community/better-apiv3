use super::{
    device::{self, Hardware},
    ledger::{Entry, Ledger},
    origin::Origin,
    verify::{self, Scope},
};
use crate::{
    dsse::{self, HEAD},
    publication::wire::{Assignment, Receipt, Status},
    release::{github::limited, sha},
};
use anyhow::{Context, Result, bail, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use chrono::Utc;
use reqwest::Client;
use secrecy::{ExposeSecret, SecretString};
use serde::{Deserialize, de::DeserializeOwned};
use std::{
    path::{Path, PathBuf},
    time::Duration,
};
use uuid::Uuid;

pub fn secret(path: &Path) -> Result<SecretString> {
    let raw = device::read(path, 16384, true)?;
    let input = std::str::from_utf8(&raw)?.trim();
    ensure!(
        input.len() >= 32 && input.bytes().all(|c| c.is_ascii_graphic()),
        "Invalid credential file"
    );

    Ok(input.to_owned().into())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Settings {
    pub base_url: String,
    pub token_file: PathBuf,
    pub github_token_file: PathBuf,
    pub key_id: String,
    pub ledger: PathBuf,
    pub scope: PathBuf,
    pub device: Hardware,
    #[serde(default = "default_interval")]
    pub min_interval_hours: u32,
}

fn default_interval() -> u32 {
    6
}

pub struct Remote {
    pub client: Client,
    pub base_url: String,
    pub token: SecretString,
}

pub fn client() -> Result<Client> {
    Ok(Client::builder()
        .user_agent("apiv3-signer/1")
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(60))
        .connect_timeout(Duration::from_secs(8))
        .build()?)
}

impl Remote {
    pub fn request(&self, path: &str) -> reqwest::RequestBuilder {
        self.client
            .get(format!("{}/internal/signing/{path}", self.base_url))
            .bearer_auth(self.token.expose_secret())
    }

    async fn get<T: DeserializeOwned>(&self, path: &str) -> Result<T> {
        let res = self.request(path).send().await?.error_for_status()?;
        ensure!(
            res.status().is_success(),
            "Unexpected redirect from signing service"
        );

        Ok(serde_json::from_slice(&limited(res, 80 << 20).await?)?)
    }

    pub async fn download(
        &self,
        task: &Assignment,
        hash: &str,
        size: i64,
        path: &Path,
    ) -> Result<()> {
        ensure!(
            crate::storage::valid_digest(hash) && (1..=512 << 20).contains(&size),
            "Invalid artifact"
        );

        let mut file = tokio::fs::File::create(path).await?;
        self.stream(task, hash, size, Some(&mut file)).await?;
        file.sync_data().await?;

        Ok(())
    }

    async fn stream(
        &self,
        task: &Assignment,
        hash: &str,
        size: i64,
        sink: Option<&mut tokio::fs::File>,
    ) -> Result<()> {
        ensure!(
            crate::storage::valid_digest(hash) && (1..=5_i64 << 30).contains(&size),
            "Invalid artifact"
        );

        let res = self
            .request(&format!("{}/files/{hash}", task.id))
            .timeout(Duration::from_secs(300))
            .send()
            .await?
            .error_for_status()?;

        ensure!(
            res.status() == 200 && res.content_length().is_none_or(|v| v == size as u64),
            "Unexpected file size or redirect"
        );

        let obj = crate::storage::Object {
            id: Uuid::nil(),
            project: Uuid::nil(),
            digest: hash.to_string(),
            bytes: size,
        };

        crate::storage::verify(
            axum::body::Body::from_stream(res.bytes_stream()),
            &obj,
            sink,
            60,
        )
        .await?;

        Ok(())
    }

    pub async fn task(&self) -> Result<Option<Assignment>> {
        self.get("next").await
    }

    pub async fn status(&self, id: Uuid) -> Result<Status> {
        self.get(&id.to_string()).await
    }

    pub async fn send(&self, id: Uuid, digest: &str, bytes: &[u8]) -> Result<Status> {
        let receipt = Receipt {
            digest: digest.into(),
            result: STANDARD.encode(bytes),
        };

        let res = self
            .client
            .post(format!("{}/internal/signing/{id}", self.base_url))
            .bearer_auth(self.token.expose_secret())
            .json(&receipt)
            .send()
            .await?
            .error_for_status()?;

        let status: Status = serde_json::from_slice(&limited(res, 16384).await?)?;
        ensure!(
            status.digest == digest && status.result_sha256 == Some(sha(bytes)) && !status.pending,
            "Incorrect receipt from server"
        );

        Ok(status)
    }

    pub async fn deliver(
        &self,
        ledger: &Ledger,
        id: Uuid,
        digest: &str,
        bytes: &[u8],
    ) -> Result<()> {
        ledger.submit(id)?;
        self.send(id, digest, bytes).await?;
        ledger.acknowledge(id, &sha(bytes))
    }

    pub async fn recover(&self, ledger: &Ledger) -> Result<bool> {
        let mut progress = false;
        for r in ledger.pending()? {
            let status = self.status(r.id).await?;
            ensure!(
                status.digest == r.digest,
                "Assignment changed after reservation"
            );

            if let Some(hash) = status.result_sha256 {
                ledger.acknowledge(r.id, &hash)?;
                progress = true;
                continue;
            }
            ensure!(
                status.pending,
                "Assignment {} requires manual reconciliation",
                r.id
            );

            if let Some(bytes) = r.result {
                self.deliver(ledger, r.id, &r.digest, &bytes).await?;
                progress = true;
            } else if r.state == "signing" {
                bail!(
                    "Device outcome unknown for {}, check the device audit log",
                    r.id
                );
            }
        }

        Ok(progress)
    }
}

pub enum Device {
    Hardware(Hardware),
    #[cfg(test)]
    Test(openssl::pkey::PKey<openssl::pkey::Private>),
}

impl Device {
    pub async fn sign(&self, kind: &str, message: &[u8]) -> Result<Vec<u8>> {
        match self {
            Self::Hardware(h) => h.sign(kind, message).await,
            #[cfg(test)]
            Self::Test(key) if matches!(kind, "sparkle-ml-dsa-87" | "sparkle-rsa-4096") => {
                crate::publication::feed::mock(key, message).await
            }
            #[cfg(test)]
            Self::Test(key) => Ok(dsse::sign(key, message)),
        }
    }
}

pub struct Poller {
    pub remote: Remote,
    pub origin: Origin,
    pub scope: Scope,
    pub ledger: Ledger,
    pub key_id: String,
    pub device: Device,
    pub now: fn() -> chrono::DateTime<Utc>,
    pub min_interval_hours: u32,
}

impl Poller {
    pub fn open(settings: Settings, init: bool) -> Result<Self> {
        verify::origin(&settings.base_url)?;
        let scope: Scope = device::yaml(&settings.scope)?;
        scope.validate()?;

        scope.key(&settings.key_id)?;
        settings.device.check()?;
        ensure!(
            (1..=744).contains(&settings.min_interval_hours),
            "Expected a 1–744 hour minimum interval"
        );

        let client = client()?;
        let origin = Origin::new(client.clone(), secret(&settings.github_token_file)?);
        let remote = Remote {
            client,
            base_url: settings.base_url,
            token: secret(&settings.token_file)?,
        };
        let ledger = Ledger::open(&settings.ledger, &settings.key_id, &scope.series(), init)?;

        Ok(Self {
            remote,
            origin,
            scope,
            ledger,
            key_id: settings.key_id,
            device: Device::Hardware(settings.device),
            now: Utc::now,
            min_interval_hours: settings.min_interval_hours,
        })
    }

    async fn check_patches(&self, task: &Assignment, c: &verify::Checked) -> Result<()> {
        use crate::publication::delta;

        for t in &c.index.targets {
            for patch in &t.patches {
                let old = c
                    .previous
                    .as_ref()
                    .and_then(|(_, old)| old.targets.iter().find(|v| v.sha256 == patch.base_sha256))
                    .context("Missing base")?;
                ensure!(old.bytes <= 256 << 20, "Delta base too large");

                let dir = tempfile::tempdir()?;
                self.remote
                    .download(task, &old.sha256, old.bytes, &dir.path().join("base"))
                    .await?;
                self.remote
                    .download(task, &t.sha256, t.bytes, &dir.path().join("target"))
                    .await?;
                delta::create(dir.path()).await?;

                let file = dir.path().join("delta");
                ensure!(
                    tokio::fs::metadata(&file).await?.len() == patch.size as u64
                        && delta::digest(&file).await? == patch.sha256,
                    "Delta does not match release"
                );
            }
        }

        Ok(())
    }

    pub async fn sign(&mut self, task: &Assignment) -> Result<Vec<u8>> {
        ensure!(
            task.key_id == self.key_id,
            "Task addressed to another signing identity"
        );

        let key = self.scope.key(&self.key_id)?;
        let series = self.scope.series();
        let now = (self.now)();
        let (checked, files) = self.scope.verify(&self.origin, task, now).await?;
        let a = &checked.approval;

        self.ledger.delegation(
            a.project_id,
            checked.revision,
            &task.delegation.payload_digest()?,
        )?;

        if let Some(prepare) = &task.prepare {
            let sig = prepare
                .signatures
                .iter()
                .find(|s| s.keyid == self.key_id)
                .context("Missing preparation signature")?;

            self.ledger.prepared(
                &series,
                a.id,
                &sha(dsse::decode(&prepare.payload, 2048)?),
                &dsse::decode(&sig.sig, 4627)?,
            )?;
        }

        if matches!(task.purpose.as_str(), "prepare" | "publish") && task.prepare.is_none() {
            if a.scheduled() {
                self.ledger.check_interval(
                    &series,
                    a.id,
                    now.timestamp() - i64::from(self.min_interval_hours) * 3600,
                )?;
            }

            let mut seen = std::collections::HashSet::new();
            for artifact in &files {
                if seen.insert((&artifact.sha256, artifact.bytes)) {
                    self.remote
                        .stream(task, &artifact.sha256, artifact.bytes, None)
                        .await?;
                }
            }

            self.check_patches(task, &checked).await?;
        }

        if let Some((h, _)) = &checked.previous
            && h.epoch == checked.head.epoch
        {
            let current = task.previous.as_ref().context("Missing current head")?;
            let sig = current
                .envelope
                .signatures
                .iter()
                .find(|s| s.keyid == key.keyid)
                .context("Previous signature is missing")?;

            self.ledger.observe(
                &series,
                h.sequence,
                &sha(dsse::decode(&current.envelope.payload, 2048)?),
                &dsse::decode(&sig.sig, 4627)?,
            )?;
        } else {
            ensure!(
                self.ledger.last_commit(&series)?.is_none(),
                "Active release is missing"
            );
        }

        let entry = Entry {
            id: task.id,
            series: &series,
            sequence: task.sequence,
            kind: &task.purpose,
            release: a.id,
            commit: &a.commit,
            authorization: &checked.head.authorization_sha256,
            digest: &task.digest,
            scheduled: a.scheduled(),
        };

        let input = dsse::pae(HEAD, &checked.body)?;
        ensure!(Utc::now() < task.expires_at, "Assignment expired");

        if let Some(stored) = self.ledger.reserve(&entry)? {
            key.verify(&input, &stored)?;
            return Ok(stored);
        }

        self.ledger.begin(task.id)?;
        let bytes = self.device.sign(key.algorithm.name(), &input).await?;
        key.verify(&input, &bytes)?;

        self.ledger.store(task.id, &task.digest, &bytes)?;
        Ok(bytes)
    }

    pub async fn once(&mut self) -> Result<bool> {
        if self.remote.recover(&self.ledger).await? {
            return Ok(true);
        }

        let Some(task) = self.remote.task().await? else {
            return Ok(false);
        };
        let result = self.sign(&task).await?;

        self.remote
            .deliver(&self.ledger, task.id, &task.digest, &result)
            .await?;

        Ok(true)
    }
}

pub async fn command(args: &[&str]) -> Result<()> {
    match args {
        ["distribution", rest @ ..] => super::distribution::command(rest).await,
        [op, path, rest @ ..] => {
            let settings: Settings = device::yaml(path.as_ref())?;
            match (*op, rest) {
                ("init", []) => {
                    Poller::open(settings, true)?;
                    Ok(())
                }
                ("run" | "once", []) => {
                    let mut p = Poller::open(settings, false)?;
                    if *op == "once" {
                        p.once().await?;
                        return Ok(());
                    }

                    loop {
                        let delay = match p.once().await {
                            Ok(true) => continue,
                            Ok(false) => 3,
                            Err(e) => {
                                eprintln!("Signer: {e}");
                                20
                            }
                        };

                        tokio::select! {
                            _ = tokio::time::sleep(Duration::from_secs(delay)) => {},
                            _ = tokio::signal::ctrl_c() => return Ok(())
                        }
                    }
                }
                _ => {
                    let scope: Scope = device::yaml(&settings.scope)?;
                    let ledger =
                        Ledger::open(&settings.ledger, &settings.key_id, &scope.series(), false)?;
                    admin(&ledger, op, rest)
                }
            }
        }
        _ => bail!("Expected apiv3-signer init|run|once|inspect|backup|abandon|distribution"),
    }
}

pub fn admin(ledger: &Ledger, op: &str, rest: &[&str]) -> Result<()> {
    match (op, rest) {
        ("backup", [path]) => ledger.backup(path.as_ref()),
        ("inspect", []) => {
            for p in ledger.pending()? {
                println!("{} {} {}", p.id, p.state, p.digest)
            }
            Ok(())
        }
        ("abandon", [id, digest]) => ledger.abandon(id.parse()?, digest),
        _ => bail!("Unknown ledger command"),
    }
}
