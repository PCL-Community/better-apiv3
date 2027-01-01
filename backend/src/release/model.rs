use super::{Result, conflict, invalid, sha};
use crate::http::ApiError;
use base64::{Engine, engine::general_purpose::STANDARD};
use chrono::{DateTime, Utc};
use openssl::{
    bn::BigNum,
    ecdsa::EcdsaSig,
    hash::MessageDigest,
    nid::Nid,
    pkey::{PKey, Public},
    sign::Verifier,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use uuid::Uuid;

pub fn component(s: &str, max: usize) -> bool {
    !s.is_empty()
        && s.len() <= max
        && !s.starts_with('-')
        && s.bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

pub fn source_name(name: &str) -> bool {
    name.len() <= 180
        && name.split_once('/').is_some_and(|(owner, repo)| {
            !owner.is_empty()
                && !repo.is_empty()
                && repo != "."
                && repo != ".."
                && owner
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
                && repo
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
        })
}

pub fn path(s: &str) -> bool {
    (1..=256).contains(&s.len())
        && s.split('/').all(|p| {
            !matches!(p, "" | "." | "..")
                && p.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
        })
}

pub fn branch(s: &str) -> bool {
    s.len() <= 121
        && path(s)
        && !s.contains("..")
        && !s.ends_with('.')
        && !s.ends_with(".lock")
        && !s.starts_with(['.', '-'])
}

pub fn workflow(s: &str) -> bool {
    s.len() <= 128
        && !s.contains('/')
        && path(s)
        && s.split_once('.')
            .is_some_and(|(base, suffix)| !base.is_empty() && matches!(suffix, "yml" | "yaml"))
}

pub fn commit(s: &str) -> bool {
    s.len() == 40
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

pub fn unique<T: Ord>(values: &[T]) -> bool {
    values.iter().collect::<BTreeSet<_>>().len() == values.len()
}

fn canonical_number(part: &str) -> bool {
    !part.is_empty()
        && part.bytes().all(|b| b.is_ascii_digit())
        && (part == "0" || !part.starts_with('0'))
}

pub fn valid_base(version: &str) -> bool {
    let mut parts = version.split('.');
    (0..3).all(|_| {
        parts
            .next()
            .is_some_and(|p| canonical_number(p) && p.parse::<u32>().is_ok_and(|v| v < 65535))
    }) && parts.next().is_none()
}

pub fn valid_version(v: &str, rule: &str) -> bool {
    v.len() <= 64
        && match rule {
            "stable" => valid_base(v),
            "beta" => v
                .split_once("-beta.")
                .is_some_and(|(base, n)| valid_base(base) && canonical_number(n)),
            "custom" => v.split_once('-').map_or_else(
                || valid_base(v),
                |(base, s)| {
                    valid_base(base)
                        && !s.is_empty()
                        && s.bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"-._".contains(&b))
                },
            ),
            _ => false,
        }
}

#[derive(
    Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Ord, PartialOrd, schemars::JsonSchema,
)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
#[schemars(rename = "BuildTarget")]
pub struct Target {
    pub platform: String,
    pub arch: String,
    pub package_format: String,
}

impl Target {
    pub fn key(&self) -> String {
        format!("{}/{}/{}", self.platform, self.arch, self.package_format)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, schemars::JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Baseline {
    pub base: String,
    pub code: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, schemars::JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Build {
    pub workflow: String,
    #[serde(default)]
    pub reusable_workflows: Vec<String>,
    #[serde(default)]
    pub follow_ups: Vec<String>,
    pub version_file: String,
    pub base_pointer: String,
    pub code_pointer: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Platform {
    pub architectures: Vec<String>,
    pub packages: Vec<String>,
    pub direct: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Descriptor {
    pub version: i32,
    pub build: Build,
    #[serde(default)]
    pub sparkle: bool,
    #[serde(default)]
    #[schemars(extend("additionalProperties" = {"type":"string", "enum":["stable","beta","nightly"]}))]
    pub channels: BTreeMap<String, String>,
    pub platforms: BTreeMap<String, Platform>,
}

impl Descriptor {
    pub fn parse(bytes: &[u8]) -> Result<Self> {
        let invalid = || conflict("BUILD_PROFILE_INVALID", "请检查仓库中的 .apiv3/release.yml");
        if bytes.len() > 65536 {
            return Err(invalid());
        }

        let d: Self = serde_saphyr::from_str(std::str::from_utf8(bytes).map_err(|_| invalid())?)
            .map_err(|_| invalid())?;
        let b = &d.build;
        let files = std::iter::once(&b.workflow)
            .chain(&b.reusable_workflows)
            .chain(&b.follow_ups)
            .collect::<Vec<_>>();

        if d.version != 1
            || d.platforms.is_empty()
            || !path(&b.version_file)
            || b.reusable_workflows.len() > 16
            || b.follow_ups.len() > 16
            || !files.iter().all(|f| workflow(f))
            || !unique(&files)
            || b.base_pointer == b.code_pointer
            || [&b.base_pointer, &b.code_pointer].iter().any(|p| {
                !p.starts_with('/')
                    || p.len() > 128
                    || p.split('~').skip(1).any(|s| !s.starts_with(['0', '1']))
            })
            || d.channels.iter().any(|(k, v)| {
                !component(k, 63) || !matches!(v.as_str(), "stable" | "beta" | "nightly")
            })
        {
            return Err(invalid());
        }

        for (platform, p) in &d.platforms {
            if !matches!(platform.as_str(), "windows" | "macos" | "linux")
                || p.architectures.is_empty()
                || !unique(&p.architectures)
                || p.architectures.iter().any(|a| {
                    !matches!(a.as_str(), "x64" | "arm64" | "universal")
                        || a == "universal" && platform != "macos"
                })
                || !p.packages.contains(&p.direct)
                || !unique(&p.packages)
                || p.packages.len() > 32
                || p.packages.iter().any(|name| !component(name, 32))
                || matches!(p.direct.as_str(), "deb" | "rpm")
            {
                return Err(invalid());
            }
        }

        Ok(d)
    }

    pub fn targets(&self) -> Vec<Target> {
        self.platforms
            .iter()
            .flat_map(|(name, p)| {
                p.architectures.iter().map(move |arch| Target {
                    platform: name.clone(),
                    arch: arch.clone(),
                    package_format: p.direct.clone(),
                })
            })
            .collect()
    }

    pub fn repositories(&self) -> Vec<String> {
        ["apt", "rpm"]
            .into_iter()
            .filter(|kind| {
                self.platforms.get("linux").is_some_and(|p| {
                    p.packages
                        .iter()
                        .any(|s| s == if *kind == "apt" { "deb" } else { "rpm" })
                })
            })
            .map(str::to_owned)
            .collect()
    }

    pub fn source_version(&self, bytes: &[u8]) -> Result<Baseline> {
        let error = || conflict("INVALID_SOURCE_VERSION", "请检查版本文件及 JSON 指针");
        let document: Value = serde_json::from_slice(bytes).map_err(|_| error())?;
        let base = document
            .pointer(&self.build.base_pointer)
            .and_then(Value::as_str)
            .filter(|v| valid_base(v))
            .ok_or_else(error)?;

        let code = document
            .pointer(&self.build.code_pointer)
            .and_then(Value::as_i64)
            .and_then(|v| i32::try_from(v).ok())
            .filter(|v| *v > 0)
            .ok_or_else(error)?;

        Ok(Baseline {
            base: base.into(),
            code,
        })
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Source {
    pub repository: String,
    pub repository_id: i64,
    pub owner_id: i64,
    pub branch: String,
    pub github: bool,
    pub commit: String,
    pub baseline: Baseline,
    pub descriptor: Descriptor,
    pub workflows: BTreeMap<String, String>,
    pub follow_up_inputs: BTreeMap<String, BTreeMap<String, Input>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, schemars::JsonSchema)]
pub struct Input {
    #[serde(default)]
    pub required: bool,
    #[serde(default)]
    pub options: Vec<String>,
    #[serde(rename = "type")]
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, schemars::JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
#[schemars(rename = "BuildSchedule")]
pub struct Schedule {
    pub cron: String,
    pub timezone: String,
    pub suffix: String,
}

impl Schedule {
    pub fn next(&self, at: DateTime<Utc>) -> Result<DateTime<Utc>> {
        use croner::Cron;

        if self.cron.len() > 96
            || self.cron.split_whitespace().count() != 5
            || !component(&self.suffix, 32)
        {
            return Err(invalid("cron"));
        }

        let zone: chrono_tz::Tz = self.timezone.parse().map_err(|_| invalid("timezone"))?;
        let cron: Cron = self.cron.parse().map_err(|_| invalid("cron"))?;
        let mut next = at.with_timezone(&zone);

        for _ in 0..4 {
            next = cron
                .find_next_occurrence(&next, false)
                .map_err(|_| invalid("cron"))?;
            if next.with_timezone(&Utc) > at && cron.is_time_matching(&next).unwrap_or(false) {
                return Ok(next.with_timezone(&Utc));
            }
        }

        Err(invalid("cron"))
    }

    pub fn slot(&self, at: DateTime<Utc>) -> Result<String> {
        let zone: chrono_tz::Tz = self.timezone.parse().map_err(|_| invalid("timezone"))?;
        Ok(at.with_timezone(&zone).format("%Y-%m-%d %H:%M").to_string())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, schemars::JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Policy {
    pub enabled: bool,
    pub epoch: i64,
    pub policy_version: i64,
    pub lifetime_hours: i32,
    pub renew_hours: i32,
    pub retention: i32,
    pub targets: Vec<Target>,
    #[schemars(extend("items" = {"type":"string", "enum":["apt","rpm"]}))]
    pub repositories: Vec<String>,
    pub sparkle: bool,
    pub mirrors: bool,
    pub github: bool,
    pub prerelease: bool,
    #[serde(default)]
    pub follow_ups: BTreeMap<String, BTreeMap<String, String>>,
    pub schedule: Option<Schedule>,
}

impl Policy {
    pub fn validate(&self, source: &Source, channel: &str) -> Result<()> {
        let d = &source.descriptor;
        let rule = d.channels.get(channel).map(String::as_str);

        if self.epoch < 1
            || self.policy_version < 1
            || !(2..=168).contains(&self.lifetime_hours)
            || !(1..self.lifetime_hours).contains(&self.renew_hours)
            || !(2..=500).contains(&self.retention)
            || self.targets.is_empty()
            || !unique(&self.targets)
            || !unique(&self.repositories)
            || self.targets.iter().any(|t| !d.targets().contains(t))
            || self
                .repositories
                .iter()
                .any(|r| !d.repositories().contains(r))
            || !self.repositories.is_empty() && !self.targets.iter().any(|t| t.platform == "linux")
            || self.sparkle && (!d.sparkle || !self.targets.iter().any(|t| t.platform == "macos"))
            || self.github && (!source.github || self.schedule.is_some())
            || !self.github && (!self.follow_ups.is_empty() || self.prerelease)
            || (!d.channels.is_empty() && rule.is_none())
            || rule.is_some_and(|r| (r == "nightly") != self.schedule.is_some())
        {
            return Err(conflict("BUILD_PROFILE_INVALID", "频道与构建来源不匹配"));
        }

        if let Some(s) = &self.schedule {
            if rule == Some("nightly") && s.suffix != "nightly" {
                return Err(invalid("suffix"));
            }
            s.next(Utc::now())?;
        }

        for (workflow, inputs) in &self.follow_ups {
            let spec = source
                .follow_up_inputs
                .get(workflow)
                .ok_or_else(|| invalid("followUps"))?;

            if spec
                .iter()
                .any(|(k, v)| v.required && inputs.get(k).is_none_or(String::is_empty))
                || inputs.iter().any(|(k, v)| {
                    v.len() > 256
                        || spec.get(k).is_none_or(|s| {
                            (!s.options.is_empty() && !s.options.contains(v))
                                || (s.kind == "boolean" && !matches!(v.as_str(), "true" | "false"))
                                || (s.kind == "number" && v.parse::<f64>().is_err())
                        })
                })
            {
                return Err(invalid("followUps"));
            }
        }

        Ok(())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Snapshot {
    pub delivery: crate::publication::delivery::Delivery,
    pub source: Source,
    pub policy: Policy,
    pub source_revision: i64,
    pub policy_revision: i64,
    pub settings_revision: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Approval {
    pub id: Uuid,
    pub org_id: Uuid,
    pub organization: String,
    pub project_id: Uuid,
    pub project: String,
    pub channel_id: Uuid,
    pub channel: String,
    pub repository_id: i64,
    pub repository: String,
    pub branch: String,
    pub commit: String,
    pub workflow: String,
    pub version: String,
    pub version_code: i32,
    pub mac_build_number: Option<i32>,
    pub draft_revision: Option<i64>,
    pub baseline_release: Option<Uuid>,
    pub translations: BTreeMap<String, String>,
    pub changes: String,
    pub snapshot: Snapshot,
    pub issued_at: DateTime<Utc>,
    pub expires_at: DateTime<Utc>,
}

impl Approval {
    pub fn scheduled(&self) -> bool {
        self.snapshot.policy.schedule.is_some()
    }

    pub fn spec(&self, attempt: i32) -> Value {
        let p = &self.snapshot.policy;
        json!({
            "targets": p.targets,
            "github": p.github,
            "repositories": p.repositories,
            "sparkle": p.sparkle,
            "macBuildNumber": self.mac_build_number,
            "attempt": attempt
        })
    }

    pub fn inputs(&self, attempt: i32, body: &[u8]) -> Value {
        json!({
            "plan_id": self.id,
            "expected_sha": self.commit,
            "channel": self.channel,
            "version": self.version,
            "version_code": self.version_code.to_string(),
            "build_spec": self.spec(attempt).to_string(),
            "plan_sha256": sha(body)
        })
    }

    pub fn run_title(&self, attempt: i32) -> String {
        format!("apiv3-{}-{attempt}", self.id)
    }
}

fn device_error() -> ApiError {
    ApiError::new(403, "APPROVAL_INVALID", "发布设备签名无效")
}

pub fn device_key(spki: &str) -> Result<PKey<Public>> {
    let der = STANDARD.decode(spki).map_err(|_| device_error())?;
    let key = PKey::public_key_from_der(&der).map_err(|_| device_error())?;

    if key.public_key_to_der().map_err(|_| device_error())? != der
        || key
            .ec_key()
            .map_err(|_| device_error())?
            .group()
            .curve_name()
            != Some(Nid::X9_62_PRIME256V1)
    {
        return Err(device_error());
    }

    Ok(key)
}

pub fn verify_device(spki: &str, body: &[u8], signature: &[u8]) -> Result<()> {
    let key = device_key(spki)?;
    if signature.len() != 64 {
        return Err(device_error());
    }

    let (x, y) = signature.split_at(32);
    let sig = EcdsaSig::from_private_components(
        BigNum::from_slice(x).map_err(|_| device_error())?,
        BigNum::from_slice(y).map_err(|_| device_error())?,
    )
    .and_then(|v| v.to_der())
    .map_err(|_| device_error())?;
    let mut v = Verifier::new(MessageDigest::sha256(), &key).map_err(|_| device_error())?;

    if !v.verify_oneshot(&sig, body).map_err(|_| device_error())? {
        return Err(device_error());
    }

    Ok(())
}
