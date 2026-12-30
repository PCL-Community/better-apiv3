use super::{
    archive,
    card::Card,
    device::{self, Hardware},
    ledger::{Entry, Ledger},
    origin::Origin,
    poll::{self, Device, Remote},
    verify::{self, Checked, Scope},
};
use crate::{
    dsse,
    publication::{
        catalog,
        delivery::Public,
        feed, pgp,
        targets::{self, Stamp},
        wire::{Assignment, Head, Index},
    },
    release::sha,
};
use anyhow::{Context, Result, bail, ensure};
use chrono::{TimeDelta, Utc};
use serde::Deserialize;
use std::{path::PathBuf, time::Duration};

pub enum Signing {
    Feed(Device),
    Repository(Card),
}

pub struct Distributor {
    pub remote: Remote,
    pub origin: Origin,
    pub ledger: Ledger,
    pub key_id: String,
    pub scopes: Vec<Scope>,
    pub signing: Signing,
}

impl Scope {
    async fn certify(&self, origin: &Origin, task: &Assignment, stamp: &Stamp) -> Result<Checked> {
        self.validate()?;

        let now = Utc::now();
        let p = &self.authority;
        let delegate = self.delegation(&task.delegation)?;
        let kind = task.purpose.as_str();
        let fresh = stamp.action == "publish";
        let (a, digest) = self.approve(&task.authorization, !fresh)?;

        ensure!(
            delegate.channel(p.channel_id)? == p
                && task.channel_id == p.channel_id
                && matches!(stamp.action.as_str(), "publish" | "renew" | "pause")
                && targets::names(&a)
                    .iter()
                    .any(|(k, arch)| k == kind && arch == &stamp.arch),
            "Distribution outside signing scope"
        );

        let lifetime = if kind == "sparkle" {
            ensure!(stamp.earlier.is_empty(), "Unexpected appcast history");
            self.policy.lifetime_hours
        } else {
            self.delivery.settings.repo(kind)?.valid_hours
        };

        ensure!(
            stamp.issued_at >= a.issued_at
                && stamp.issued_at <= now
                && stamp.revision > 0
                && stamp.number > 0
                && stamp.expires_at == stamp.issued_at + TimeDelta::hours(lifetime.into())
                && stamp.expires_at <= delegate.expires_at
                && task.expires_at > now
                && task.expires_at <= stamp.expires_at
                && (!fresh || task.expires_at <= a.expires_at),
            "Invalid distribution lifetime"
        );

        let previous = task
            .previous
            .as_ref()
            .map(|v| v.verify(&self.roots, p.channel_id))
            .transpose()?;

        let h = if fresh {
            let h = Head::verify(
                task.prepare
                    .as_ref()
                    .context("Missing signed release preparation")?,
                p,
            )?;

            ensure!(
                h.operation == "prepare"
                    && h.issued_at >= a.issued_at
                    && h.issued_at <= stamp.issued_at,
                "Invalid preparation"
            );

            if let Some((prior, old)) = &previous {
                ensure!(
                    (prior.epoch, prior.sequence) < (p.epoch, h.sequence)
                        && prior.release_id != a.id
                        && (a.scheduled() || old.version_code < a.version_code),
                    "Release is out of sequence"
                );

                if a.scheduled() {
                    origin.history(&a, &old.commit).await?
                }
            }

            h
        } else {
            let (h, _) = previous.as_ref().context("Missing active release")?;
            ensure!(
                h.matches(p)
                    && task.prepare.is_none()
                    && (stamp.action == "pause" || h.operation != "pause"),
                "Maintenance would change the release"
            );

            h.clone()
        };

        ensure!(
            h.sequence < task.sequence
                && h.expires_at > now
                && h.release_id == a.id
                && h.authorization_sha256 == digest,
            "Distribution does not match the signed release"
        );

        let index = Index::parse(&dsse::decode(&task.index, 16 << 20)?, &h)?;
        let body = dsse::decode(&task.body, 2 << 20)?;
        ensure!(sha(&body) == task.digest, "Wrong assignment digest");

        let c = Checked {
            head: h,
            approval: a,
            index,
            body,
            previous,
            revision: delegate.revision,
        };

        if fresh {
            self.scheduled(origin, &task.authorization, &c.approval)
                .await?;
            let (files, number) = origin.evidence(&c.approval, &task.authorization).await?;

            ensure!(
                stamp.number == number,
                "Package version is not bound to the run"
            );

            self.index(&c, &files, number)?;
        }

        Ok(c)
    }
}

impl Distributor {
    async fn reproduce(
        &self,
        scope: &Scope,
        c: &Checked,
        task: &Assignment,
        stamp: &Stamp,
    ) -> Result<()> {
        let a = &c.approval;
        let dir = pgp::home()?;
        let policy = &scope.authority;
        let kind = task.purpose.as_str();

        if kind == "sparkle" {
            ensure!(
                feed::xml(a, &c.index, policy, &scope.public_base_url, stamp)? == c.body,
                "Unexpected appcast"
            );

            if stamp.action != "pause" {
                let f = c
                    .index
                    .files
                    .iter()
                    .find(|f| f.sparkle && f.arch.as_deref() == Some(&stamp.arch))
                    .context("Missing archive")?;
                let path = dir.path().join("archive");

                self.remote
                    .download(task, &f.sha256, f.bytes, &path)
                    .await?;

                let raw = tokio::fs::read(path).await?;
                let signature = dsse::decode(
                    f.sparkle_signature
                        .as_deref()
                        .context("Missing Ed25519 signature")?,
                    64,
                )?;

                let build = f
                    .sparkle_version
                    .as_deref()
                    .context("Missing build number")?;
                archive::verify(&raw, &signature, &scope.delivery.key("archive")?.material)?;
                archive::check(&raw, &scope.delivery, &a.version, build, &stamp.arch)?;
            }
        } else {
            let list = catalog::select(&c.index, a, policy, kind, stamp)?;
            for item in &list {
                let hash = &item.package.sha256;
                self.remote
                    .download(task, hash, item.bytes, &dir.path().join(hash))
                    .await?;
            }

            let expected = catalog::generate(dir.path(), a, kind, stamp, &list).await?;
            ensure!(
                expected.statement == c.body,
                "Unexpected repository metadata"
            );
        }

        Ok(())
    }

    async fn request(&self, key: &Public, data: &[u8]) -> Result<Vec<u8>> {
        match &self.signing {
            Signing::Feed(d) => {
                let k = key.feed()?;
                let bytes = d.sign(&format!("sparkle-{}", k.scheme), data).await?;
                feed::verify(&k, data, &bytes).await?;
                Ok(bytes)
            }
            Signing::Repository(card) => {
                let detached = String::from_utf8(card.sign(data, false).await?)?;
                let inline = if key.usage == "apt" {
                    Some(String::from_utf8(card.sign(data, true).await?)?)
                } else {
                    None
                };
                let bytes = serde_json::to_vec(&pgp::Signed { detached, inline })?;
                pgp::verify(key, data, &bytes).await?;

                Ok(bytes)
            }
        }
    }

    pub async fn sign(&mut self, task: &Assignment) -> Result<Vec<u8>> {
        let scope = self
            .scopes
            .iter()
            .find(|s| s.authority.channel_id == task.channel_id)
            .context("Unknown channel")?;

        let key = scope
            .delivery
            .keys
            .iter()
            .find(|k| k.key_id == self.key_id && k.usage == task.purpose)
            .context("No such signing role")?;

        ensure!(
            task.key_id == key.key_id,
            "Task belongs to a different device"
        );

        if task.purpose == "sparkle" {
            let feed = key.feed()?;
            ensure!(
                scope
                    .authority
                    .sparkle_keys
                    .as_ref()
                    .is_some_and(|keys| keys.contains(&feed)),
                "Missing Sparkle delegation"
            );
        }

        let stamp: Stamp = serde_json::from_value(task.context.clone())?;
        let c = scope.certify(&self.origin, task, &stamp).await?;

        self.ledger.delegation(
            c.approval.project_id,
            c.revision,
            &task.delegation.payload_digest()?,
        )?;

        self.reproduce(scope, &c, task, &stamp).await?;
        ensure!(task.expires_at > Utc::now(), "Expired signing task");

        let a = &c.approval;
        let series = format!("{}:{}:{}", task.channel_id, task.purpose, stamp.arch);
        let entry = Entry {
            id: task.id,
            series: &series,
            sequence: stamp.revision,
            kind: &task.purpose,
            release: a.id,
            commit: &a.commit,
            authorization: &c.head.authorization_sha256,
            digest: &task.digest,
            scheduled: a.scheduled(),
        };

        if let Some(bytes) = self.ledger.reserve(&entry)? {
            return Ok(bytes);
        }

        self.ledger.begin(task.id)?;
        let bytes = self.request(key, &c.body).await?;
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

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Settings {
    scopes: Vec<PathBuf>,
    base_url: String,
    key_id: String,
    ledger: PathBuf,
    github_token_file: PathBuf,
    token_file: PathBuf,
    device: Option<Hardware>,
    gnupg_home: Option<PathBuf>,
}

pub async fn command(args: &[&str]) -> Result<()> {
    let [op, path, rest @ ..] = args else {
        bail!("Expected distribution init|run|once|inspect|abandon|backup config.yml")
    };
    let config: Settings = device::yaml(path.as_ref())?;
    verify::origin(&config.base_url)?;

    let mut scopes: Vec<Scope> = vec![];
    for file in config.scopes {
        let s: Scope = device::yaml(&file)?;
        ensure!(
            scopes
                .iter()
                .all(|v| v.authority.project_id == s.authority.project_id
                    && v.authority.channel_id != s.authority.channel_id),
            "Expected unique channels in one project"
        );

        scopes.push(s);
    }

    let project = scopes
        .first()
        .context("No local policy")?
        .authority
        .project_id;
    let key_id = config.key_id;
    let series = format!("distribution:{project}");

    if !matches!(*op, "init" | "run" | "once") {
        return poll::admin(
            &Ledger::open(&config.ledger, &key_id, &series, false)?,
            op,
            rest,
        );
    }

    ensure!(rest.is_empty(), "Unexpected argument");

    for scope in &scopes {
        scope.validate()?
    }

    let key = scopes
        .iter()
        .flat_map(|s| s.delivery.keys.iter())
        .find(|k| k.key_id == key_id)
        .context("Key not in scope")?;

    let signing = match (key.usage.as_str(), config.device, config.gnupg_home) {
        ("sparkle", Some(h), None) => {
            h.check()?;
            Signing::Feed(Device::Hardware(h))
        }
        ("apt" | "rpm", None, Some(home)) => {
            let c = Card::new(home, key.fingerprint()?.into());
            c.check().await?;
            Signing::Repository(c)
        }
        _ => bail!("Unexpected signing device"),
    };

    let client = poll::client()?;
    let origin = Origin::new(client.clone(), poll::secret(&config.github_token_file)?);
    let remote = Remote {
        client,
        base_url: config.base_url,
        token: poll::secret(&config.token_file)?,
    };
    let ledger = Ledger::open(&config.ledger, &key_id, &series, *op == "init")?;

    let mut d = Distributor {
        remote,
        origin,
        scopes,
        key_id,
        signing,
        ledger,
    };

    if *op == "init" {
        return Ok(());
    }
    if *op == "once" {
        d.once().await?;
        return Ok(());
    }

    loop {
        let delay = match d.once().await {
            Ok(true) => continue,
            Ok(false) => 3,
            Err(e) => {
                eprintln!("Distribution: {e}");
                20
            }
        };

        tokio::select! {
            _ = tokio::time::sleep(Duration::from_secs(delay)) => {},
            _ = tokio::signal::ctrl_c() => return Ok(())
        }
    }
}
