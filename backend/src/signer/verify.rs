use super::origin::Origin;
use crate::{
    dsse::{self, Key},
    publication::{
        round,
        trust::{Authority, Bundle, PolicyFile},
        wire::*,
    },
    release::{
        files::Artifact,
        model::{self, Approval, Policy, Source},
        sha,
    },
    storage::valid_digest,
};
use anyhow::{Context, Result, ensure};
use chrono::{DateTime, TimeDelta, Utc};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use url::Url;

#[derive(Serialize, Deserialize, Clone, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Scope {
    pub organization: String,
    pub delivery: crate::publication::delivery::Delivery,
    pub authority: Authority,
    pub source: Source,
    pub policy: Policy,
    pub approved_devices: Vec<String>,
    pub public_base_url: String,
    pub mirror_prefixes: Vec<String>,
    pub required_mirror_prefixes: Vec<String>,
    pub roots: [String; 2],
    pub minimum_revision: i32,
    pub policy_sha256: String,
}

pub fn origin(base: &str) -> Result<()> {
    let url = Url::parse(base)?;
    ensure!(
        url.scheme() == "https"
            && url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none()
            && url.fragment().is_none()
            && url.path() == "/"
            && url.origin().ascii_serialization() == base,
        "Expected a canonical HTTPS origin"
    );

    Ok(())
}

fn mirror(base: &str) -> bool {
    Url::parse(base).is_ok_and(|url| {
        url.scheme() == "https"
            && url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none()
            && url.fragment().is_none()
            && url.as_str().trim_end_matches('/') == base
    })
}

pub struct Checked {
    pub head: Head,
    pub approval: Approval,
    pub index: Index,
    pub body: Vec<u8>,
    pub previous: Option<(Head, Index)>,
    pub revision: i32,
}

impl Scope {
    pub fn validate(&self) -> Result<()> {
        origin(&self.public_base_url)?;
        let s = &self.source;
        let p = &self.authority;
        self.policy.validate(s, &p.channel)?;
        self.delivery.ready(&self.policy)?;

        ensure!(
            self.minimum_revision > 0
                && valid_digest(&self.policy_sha256)
                && self.roots.iter().all(|s| valid_digest(s))
                && self.roots[0] != self.roots[1]
                && p.policy_version == self.policy.policy_version
                && p.epoch == self.policy.epoch
                && self.policy.enabled
                && model::component(&self.organization, 63)
                && model::source_name(&s.repository)
                && s.repository_id > 0
                && s.owner_id > 0
                && model::branch(&s.branch)
                && self.mirror_prefixes.iter().all(|s| mirror(s))
                && self
                    .required_mirror_prefixes
                    .iter()
                    .all(|p| self.mirror_prefixes.contains(p))
                && (!self.policy.mirrors || !self.mirror_prefixes.is_empty()),
            "Invalid signing scope"
        );

        dsse::pair(&p.keys)?;
        let b = &s.descriptor.build;
        ensure!(
            std::iter::once(&b.workflow)
                .chain(&b.reusable_workflows)
                .chain(&b.follow_ups)
                .all(|name| model::workflow(name)
                    && s.workflows.get(name).is_some_and(|d| valid_digest(d))),
            "Missing workflow pin"
        );

        ensure!(
            self.policy.schedule.is_some() || !self.approved_devices.is_empty(),
            "Expected at least one release device"
        );

        for device in &self.approved_devices {
            model::device_key(device)?;
        }

        Ok(())
    }

    pub fn key(&self, key: &str) -> Result<&Key> {
        self.authority
            .keys
            .iter()
            .find(|k| k.keyid == key)
            .context("Key outside local signing scope")
    }

    pub fn delegation(&self, bundle: &Bundle) -> Result<PolicyFile> {
        let file = bundle.verify(&self.roots)?;
        ensure!(
            file.channel(self.authority.channel_id)? == &self.authority
                && file.expires_at > Utc::now()
                && file.revision >= self.minimum_revision
                && (file.revision != self.minimum_revision
                    || bundle.payload_digest()? == self.policy_sha256),
            "Delegation differs from the locally approved policy"
        );

        Ok(file)
    }

    pub fn series(&self) -> String {
        format!("{}:{}", self.authority.channel_id, self.authority.epoch)
    }

    pub fn approve(&self, auth: &Authorization, maintenance: bool) -> Result<(Approval, String)> {
        let raw = dsse::decode(&auth.approval, 1 << 20)?;
        let a: Approval = serde_json::from_slice(&raw)?;
        let p = &self.authority;
        let s = &a.snapshot.source;

        ensure!(
            a.organization == self.organization
                && a.org_id == p.org_id
                && a.project_id == p.project_id
                && a.project == p.project
                && a.channel_id == p.channel_id
                && a.channel == p.channel
                && a.repository_id == s.repository_id
                && a.repository == s.repository
                && a.branch == s.branch
                && a.workflow == s.descriptor.build.workflow
                && s.repository_id == self.source.repository_id
                && s.owner_id == self.source.owner_id
                && s.repository == self.source.repository
                && s.branch == self.source.branch
                && s.workflows == self.source.workflows
                && s.descriptor == self.source.descriptor
                && a.snapshot.delivery == self.delivery
                && a.snapshot.policy == self.policy
                && a.version_code > 0
                && !a.id.is_nil()
                && model::commit(&a.commit)
                && a.issued_at <= Utc::now()
                && a.expires_at > a.issued_at
                && a.expires_at - a.issued_at <= TimeDelta::hours(2),
            "Approval outside local policy"
        );

        if !maintenance {
            ensure!(
                a.expires_at > Utc::now() && auth.attempt >= 1 && auth.run_id > 0,
                "Approval expired or missing build"
            );

            if a.scheduled() {
                ensure!(
                    a.draft_revision.is_none()
                        && auth.signature.is_none()
                        && auth.device.is_none()
                        && !self.policy.github
                        && a.changes == format!("Commit {}", a.commit)
                        && a.translations.len() == 1
                        && a.translations.values().next() == Some(&a.changes),
                    "Unexpected scheduled release"
                );
            } else {
                let rule = s
                    .descriptor
                    .channels
                    .get(&a.channel)
                    .map_or("custom", String::as_str);

                ensure!(
                    a.draft_revision.is_some_and(|n| n > 0)
                        && a.baseline_release.is_none()
                        && model::valid_version(&a.version, rule)
                        && !a.changes.trim().is_empty()
                        && a.translations.values().any(|v| v == &a.changes),
                    "Unexpected manual release"
                );

                let device = auth.device.as_ref().context("Missing release device")?;
                ensure!(
                    self.approved_devices.contains(device),
                    "Release device is not independently approved"
                );

                model::verify_device(
                    device,
                    &raw,
                    &dsse::decode(
                        auth.signature
                            .as_deref()
                            .context("Missing device signature")?,
                        64,
                    )?,
                )?;
            }
        }

        Ok((a, sha(raw)))
    }

    pub fn check(&self, task: &Assignment, now: DateTime<Utc>) -> Result<Checked> {
        self.validate()?;

        let p = &self.authority;
        let file = self.delegation(&task.delegation)?;
        ensure!(
            file.channel(p.channel_id)? == p
                && file.expires_at > now
                && task.expires_at > now
                && task.channel_id == p.channel_id
                && task.sequence > 0,
            "Invalid delegation or expired task"
        );

        let body = dsse::decode(&task.body, 2 << 20)?;
        ensure!(sha(&body) == task.digest, "Incorrect task digest");

        let maintenance = matches!(task.purpose.as_str(), "pause" | "renew");
        let (a, digest) = self.approve(&task.authorization, maintenance)?;
        let h: Head = serde_json::from_slice(&body)?;

        ensure!(
            h.matches(p)
                && h.release_id == a.id
                && h.sequence == task.sequence
                && h.operation == task.purpose
                && h.authorization_sha256 == digest
                && (maintenance || matches!(h.operation.as_str(), "prepare" | "publish"))
                && h.issued_at <= now + TimeDelta::minutes(2)
                && h.issued_at >= a.issued_at
                && h.expires_at > now
                && h.expires_at <= file.expires_at
                && h.expires_at - h.issued_at
                    <= TimeDelta::hours(i64::from(self.policy.lifetime_hours))
                && task.expires_at <= h.expires_at
                && (maintenance || task.expires_at <= a.expires_at),
            "Invalid channel head"
        );

        let index = Index::parse(&dsse::decode(&task.index, 16 << 20)?, &h)?;
        let previous = task
            .previous
            .as_ref()
            .map(|c| c.verify(&self.roots, p.channel_id))
            .transpose()?;

        if let Some((old, prior)) = &previous {
            ensure!(
                old.org_id == p.org_id
                    && old.project_id == p.project_id
                    && old.channel_id == p.channel_id
                    && old.policy_version <= p.policy_version
                    && (old.epoch, old.sequence) < (p.epoch, h.sequence),
                "Prior head is outside the signed sequence"
            );

            if maintenance {
                ensure!(
                    old.same_release(&h)
                        && old.expires_at > now
                        && old.issued_at <= h.issued_at
                        && old.epoch == p.epoch
                        && old.policy_version == p.policy_version
                        && (h.operation == "pause" || old.operation != "pause"),
                    "Maintenance changed the current release or resumed a pause"
                );

                if h.operation == "renew" || old.operation == "pause" {
                    let lead = self.policy.renew_hours;
                    let mut due = old.expires_at - TimeDelta::hours(lead.into());

                    for kind in &self.policy.repositories {
                        let lifetime = self.delivery.settings.repo(kind)?.valid_hours;
                        due = due.min(
                            old.issued_at
                                + TimeDelta::hours((lifetime - lead.min(lifetime / 2)).into()),
                        );
                    }

                    ensure!(
                        now + TimeDelta::minutes(2) >= due,
                        "Outside the renewal window"
                    );
                }
            } else {
                ensure!(
                    old.release_id != a.id
                        && (a.scheduled() || a.version_code > prior.version_code),
                    "Invalid release order"
                );
            }
        } else {
            ensure!(!maintenance, "Maintenance requires a current head")
        }

        if !maintenance && round::external(&a) && h.operation == "publish" {
            let prepare = Head::verify(
                task.prepare
                    .as_ref()
                    .context("Missing signed preparation")?,
                p,
            )?;

            ensure!(
                prepare.operation == "prepare"
                    && prepare.same_release(&h)
                    && prepare.sequence < h.sequence
                    && prepare.issued_at <= h.issued_at
                    && prepare.expires_at > now,
                "Mismatched or expired preparation"
            );
        } else {
            ensure!(
                task.prepare.is_none() && (h.operation != "prepare" || round::external(&a)),
                "Unexpected preparation"
            )
        }

        Ok(Checked {
            head: h,
            approval: a,
            index,
            body,
            previous,
            revision: file.revision,
        })
    }

    pub async fn scheduled(
        &self,
        origin: &Origin,
        auth: &Authorization,
        a: &Approval,
    ) -> Result<()> {
        if let Some(schedule) = &self.policy.schedule {
            let version = if let Some(release) = a.baseline_release {
                let current = auth.baseline.as_ref().context("Missing baseline")?;
                let raw = dsse::decode(&current.envelope.payload, 2048)?;
                let h: Head = serde_json::from_slice(&raw)?;
                let (h, i) = current.verify(&self.roots, h.channel_id)?;

                ensure!(
                    h.release_id == release
                        && h.channel_id != a.channel_id
                        && h.project_id == a.project_id
                        && i.repository_id == a.repository_id
                        && h.expires_at > Utc::now()
                        && h.operation != "pause"
                        && model::valid_base(&i.version)
                        && current.delegation.verify(&self.roots)?.expires_at > Utc::now(),
                    "Invalid release baseline"
                );

                model::Baseline {
                    base: i.version,
                    code: i.version_code,
                }
            } else {
                ensure!(auth.baseline.is_none(), "Unexpected baseline");
                origin.baseline(a).await?
            };

            ensure!(
                a.version == format!("{}-{}.{}", version.base, schedule.suffix, &a.commit[..12])
                    && a.version_code == version.code,
                "Scheduled version does not match its source"
            );
        }

        Ok(())
    }

    pub async fn verify(
        &self,
        origin: &Origin,
        task: &Assignment,
        now: DateTime<Utc>,
    ) -> Result<(Checked, Vec<Artifact>)> {
        let checked = self.check(task, now)?;
        let a = &checked.approval;

        if matches!(checked.head.operation.as_str(), "publish" | "prepare") {
            self.scheduled(origin, &task.authorization, a).await?;
            if a.scheduled()
                && let Some((_, prior)) = &checked.previous
            {
                origin.history(a, &prior.commit).await?
            }

            let (files, number) = origin.evidence(a, &task.authorization).await?;
            self.index(&checked, &files, number)?;

            if self.policy.github && checked.head.operation == "publish" {
                origin.published(a, &files).await?;
            }

            return Ok((checked, files));
        }

        Ok((checked, Vec::new()))
    }

    pub(super) fn index(&self, c: &Checked, files: &[Artifact], number: i64) -> Result<()> {
        let a = &c.approval;
        let mut expected = Index::new(a);

        for f in files {
            let mut mirrors = vec![];
            let mut patches = vec![];
            let mut packages = vec![];

            if let Some(t) = &f.target {
                let item = c
                    .index
                    .targets
                    .iter()
                    .find(|t| t.name == f.name)
                    .context("Missing direct update")?;
                let mut paths = BTreeSet::new();

                for url in &item.mirrors {
                    ensure!(
                        self.policy.mirrors
                            && paths.insert(url)
                            && mirror(url)
                            && self.mirror_prefixes.iter().any(|prefix| {
                                url.strip_prefix(prefix)
                                    .and_then(|s| {
                                        s.strip_prefix(&format!("/objects/{}/", a.project_id))
                                    })
                                    .and_then(|rest| rest.split_once('/'))
                                    .is_some_and(|(id, hash)| {
                                        id.parse::<uuid::Uuid>().is_ok() && hash == f.sha256
                                    })
                            }),
                        "Unapproved mirror URL"
                    );

                    mirrors.push(url.clone());
                }

                if self.policy.mirrors {
                    ensure!(
                        self.required_mirror_prefixes
                            .iter()
                            .all(|base| item
                                .mirrors
                                .iter()
                                .any(|url| url
                                    .starts_with(&format!("{base}/objects/{}/", a.project_id)))),
                        "A required mirror is missing"
                    );
                }

                ensure!(
                    item.patches.is_empty()
                        || item.patches.len() == 1
                            && t.platform == "windows"
                            && t.format == "single_file"
                            && f.bytes <= 256 << 20,
                    "Too many delta bases"
                );

                for patch in &item.patches {
                    let (h, old) = c.previous.as_ref().context("Missing delta base")?;
                    ensure!(
                        h.operation != "pause"
                            && old.targets.iter().any(|b| b.arch == t.arch
                                && b.package_format == t.package_format
                                && b.platform == t.platform
                                && b.sha256 == patch.base_sha256)
                            && patch.target_sha256 == f.sha256
                            && patch.name
                                == format!("{}_{}.patch", patch.base_sha256, patch.target_sha256)
                            && valid_digest(&patch.sha256)
                            && patch.size > 0
                            && patch.size < f.bytes
                            && patch.urls
                                == [url(&self.public_base_url, a, &patch.sha256, &patch.name)],
                        "Patch is unrelated to current release"
                    );

                    patches.push(patch.clone());
                }

                let repos: &[String] = if t.platform == "linux" {
                    &self.policy.repositories
                } else {
                    &[]
                };

                ensure!(
                    item.repository_packages.len() == repos.len(),
                    "Missing repository packages"
                );

                for (kind, p) in repos.iter().zip(&item.repository_packages) {
                    let f = files
                        .iter()
                        .find(|b| {
                            b.name == p.file
                                && b.repository.as_ref() == Some(kind)
                                && b.arch.as_ref() == Some(&t.arch)
                        })
                        .context("Package differs from build proof")?;

                    let metadata = crate::publication::linux::metadata(
                        a,
                        f,
                        &p.package_name,
                        &self.public_base_url,
                        number,
                    )?;

                    ensure!(&metadata == p, "Unauthorized package metadata");
                    packages.push(metadata);
                }
            }

            expected.add(a, &self.public_base_url, f, mirrors, patches, packages);
        }

        ensure!(
            expected == c.index,
            "Signed index is inconsistent with the verified build"
        );

        Ok(())
    }
}
