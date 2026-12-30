use super::trust::{Authority, Bundle};
use crate::{
    dsse::{self, Envelope, HEAD},
    release::{files::Artifact, model::Approval, sha},
    storage::valid_digest,
};
use anyhow::{Result, ensure};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Reference {
    pub sha256: String,
    pub bytes: i64,
}

impl Reference {
    pub fn new(raw: &[u8]) -> Self {
        Self {
            sha256: sha(raw),
            bytes: raw.len() as i64,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Head {
    pub org_id: Uuid,
    pub project_id: Uuid,
    pub project: String,
    pub channel_id: Uuid,
    pub channel: String,
    pub epoch: i64,
    pub policy_version: i64,
    pub sequence: i64,
    pub operation: String,
    pub release_id: Uuid,
    pub authorization_sha256: String,
    pub issued_at: DateTime<Utc>,
    pub expires_at: DateTime<Utc>,
    pub index: Reference,
}

impl Head {
    pub fn matches(&self, p: &Authority) -> bool {
        self.org_id == p.org_id
            && self.project_id == p.project_id
            && self.project == p.project
            && self.channel_id == p.channel_id
            && self.channel == p.channel
            && self.epoch == p.epoch
            && self.policy_version == p.policy_version
            && self.sequence > 0
            && !self.release_id.is_nil()
            && valid_digest(&self.authorization_sha256)
            && valid_digest(&self.index.sha256)
            && (1..=16 * 1024 * 1024).contains(&self.index.bytes)
            && self.issued_at < self.expires_at
            && self.issued_at <= Utc::now()
    }

    pub fn verify(envelope: &Envelope, p: &Authority) -> Result<Self> {
        let h: Self = serde_json::from_slice(&envelope.verify(HEAD, &p.keys)?)?;
        ensure!(h.matches(p), "Channel scope mismatch");
        Ok(h)
    }

    pub fn same_release(&self, other: &Self) -> bool {
        self.release_id == other.release_id
            && self.index == other.index
            && self.authorization_sha256 == other.authorization_sha256
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Package {
    pub repository: String,
    pub arch: String,
    pub file: String,
    pub sha256: String,
    pub package_name: String,
    pub package_version: String,
    pub native_arch: String,
    pub base_url: String,
    pub channel: String,
    pub component: Option<String>,
    pub repo_id: Option<String>,
    pub key_sha256: String,
    pub fingerprints: Vec<String>,
    pub package_fingerprints: Vec<String>,
    pub require_package_sig: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Patch {
    pub name: String,
    pub size: i64,
    pub sha256: String,
    pub base_sha256: String,
    pub target_sha256: String,
    pub urls: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Target {
    pub platform: String,
    pub arch: String,
    pub package_format: String,
    pub format: String,
    pub name: String,
    pub bytes: i64,
    pub sha256: String,
    pub url: String,
    pub mirrors: Vec<String>,
    pub patches: Vec<Patch>,
    pub repositories: Vec<String>,
    pub repository_packages: Vec<Package>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct File {
    pub name: String,
    pub sha256: String,
    pub bytes: i64,
    pub publish: bool,
    pub arch: Option<String>,
    pub sparkle: bool,
    pub sparkle_signature: Option<String>,
    pub sparkle_version: Option<String>,
    pub url: Option<String>,
    pub repository: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Index {
    pub org_id: Uuid,
    pub project_id: Uuid,
    pub project: String,
    pub channel_id: Uuid,
    pub channel: String,
    pub release_id: Uuid,
    pub repository_id: i64,
    pub commit: String,
    pub version: String,
    pub version_code: i32,
    pub changes: String,
    pub targets: Vec<Target>,
    pub files: Vec<File>,
}

pub fn url(base: &str, a: &Approval, digest: &str, file: &str) -> String {
    format!(
        "{base}/v3/{}/{}/objects/{digest}/{file}",
        a.organization, a.project
    )
}

impl Index {
    pub fn new(a: &Approval) -> Self {
        Self {
            org_id: a.org_id,
            project_id: a.project_id,
            project: a.project.clone(),
            channel_id: a.channel_id,
            channel: a.channel.clone(),
            release_id: a.id,
            repository_id: a.repository_id,
            commit: a.commit.clone(),
            version: a.version.clone(),
            version_code: a.version_code,
            changes: a.changes.clone(),
            targets: vec![],
            files: vec![],
        }
    }

    pub fn add(
        &mut self,
        a: &Approval,
        base: &str,
        f: &Artifact,
        mirrors: Vec<String>,
        patches: Vec<Patch>,
        packages: Vec<Package>,
    ) {
        let origin = if f.sparkle {
            a.snapshot
                .delivery
                .settings
                .sparkle
                .as_ref()
                .and_then(|s| s.enclosure_base_url.as_deref())
                .map(|s| s.trim_end_matches('/'))
                .unwrap_or(base)
        } else {
            base
        };
        let path = url(origin, a, &f.sha256, &f.name);
        if let Some(t) = &f.target {
            let repos = if t.platform == "linux" {
                a.snapshot.policy.repositories.clone()
            } else {
                vec![]
            };

            self.targets.push(Target {
                platform: t.platform.clone(),
                arch: t.arch.clone(),
                package_format: t.package_format.clone(),
                format: t.format.clone(),
                name: f.name.clone(),
                bytes: f.bytes,
                sha256: f.sha256.clone(),
                url: path.clone(),
                mirrors,
                patches,
                repositories: repos,
                repository_packages: packages,
            });
        }

        self.files.push(File {
            name: f.name.clone(),
            sha256: f.sha256.clone(),
            bytes: f.bytes,
            publish: f.publish,
            arch: f.arch.clone(),
            sparkle: f.sparkle,
            sparkle_signature: f.sparkle_signature.clone(),
            sparkle_version: f.sparkle_version.clone(),
            url: Some(path),
            repository: f.repository.clone(),
        });
    }

    pub fn parse(bytes: &[u8], h: &Head) -> Result<Self> {
        ensure!(Reference::new(bytes) == h.index, "Index digest mismatch");

        let i: Self = serde_json::from_slice(bytes)?;
        ensure!(
            i.org_id == h.org_id
                && i.project_id == h.project_id
                && i.project == h.project
                && i.channel_id == h.channel_id
                && i.channel == h.channel
                && i.release_id == h.release_id,
            "Index scope mismatch"
        );

        Ok(i)
    }
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Current {
    pub envelope: Envelope,
    pub index: String,
    pub delegation: Bundle,
}

impl Current {
    pub fn verify(&self, pins: &[String; 2], channel: Uuid) -> Result<(Head, Index)> {
        let p = self.delegation.verify(pins)?;
        let h = Head::verify(&self.envelope, p.channel(channel)?)?;
        ensure!(
            matches!(h.operation.as_str(), "publish" | "renew" | "pause"),
            "Invalid active operation"
        );

        let i = Index::parse(&dsse::decode(&self.index, 16 << 20)?, &h)?;
        Ok((h, i))
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Evidence {
    pub metadata: String,
    pub evidence: String,
    pub received_at: DateTime<Utc>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Authorization {
    pub approval: String,
    pub device: Option<String>,
    pub signature: Option<String>,
    pub attempt: i32,
    pub run_id: i64,
    pub files: Vec<Evidence>,
    pub baseline: Option<Current>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Assignment {
    pub id: Uuid,
    pub key_id: String,
    pub purpose: String,
    pub channel_id: Uuid,
    pub sequence: i64,
    pub body: String,
    pub digest: String,
    pub authorization: Authorization,
    pub delegation: Bundle,
    pub previous: Option<Current>,
    pub prepare: Option<Envelope>,
    pub index: String,
    pub expires_at: DateTime<Utc>,
    pub context: Value,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Receipt {
    pub digest: String,
    pub result: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Status {
    pub digest: String,
    pub result_sha256: Option<String>,
    pub pending: bool,
}
