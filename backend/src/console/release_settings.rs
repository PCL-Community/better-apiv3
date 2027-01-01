use super::distribution_lists::Format;
use crate::{
    dsse::Key,
    publication::{delivery::Delivery, trust::Authority},
    release::{
        github::InstallUrls,
        model::{Policy, Source, Target},
    },
};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use uuid::Uuid;

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
enum VersionRule {
    Custom,
    Semver,
    Beta,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct ReleaseSettings {
    org_id: Uuid,
    organization: String,
    project: String,
    targets: Vec<ReleaseTarget>,
    members: Vec<ReleaseMember>,
    heads: Vec<ReleaseHead>,
    #[serde(skip_serializing_if = "Option::is_none")]
    policies: Option<Vec<Authority>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    policy_error: Option<String>,
    trust: Option<DelegationSummary>,
    revision: i64,
    source: Option<Source>,
    source_revision: i64,
    channels: Vec<ReleaseChannel>,
    devices: Vec<ReleaseDevice>,
    mirrors: bool,
    repositories: Vec<Format>,
    sparkle: bool,
    counters: ReleaseCounters,
    github_id: i64,
    install: Option<InstallUrls>,
    public_base_url: Option<String>,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct ReleaseTarget {
    id: Uuid,
    #[serde(flatten)]
    target: Target,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct ReleaseHead {
    channel_id: Uuid,
    release_id: Uuid,
    paused: bool,
    version: String,
    published_at: Option<String>,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct ReleaseMember {
    id: i64,
    login: String,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct ReleaseChannel {
    id: Uuid,
    name: String,
    slug: String,
    policy: Option<Policy>,
    #[serde(skip_serializing_if = "Option::is_none")]
    delivery: Option<Delivery>,
    revision: i64,
    keys: Vec<ChannelKey>,
    version_rule: VersionRule,
    busy: bool,
    hashes: Option<BTreeMap<String, String>>,
    last_commit: Option<String>,
    next_at: Option<String>,
    schedule_error: Option<String>,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct ChannelKey {
    epoch: i64,
    key: Key,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct ReleaseDevice {
    id: Uuid,
    name: String,
    fingerprint: String,
    own: bool,
    spki: String,
    github_id: i64,
    channels: Vec<Uuid>,
    login: String,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct ReleaseCounters {
    manual: i64,
    mac: i64,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct DelegationSummary {
    digest: String,
    revision: i32,
    expires_at: String,
    pins: Vec<String>,
    stale_sparkle_channels: Vec<Uuid>,
    channels: BTreeMap<String, DelegatedChannel>,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct DelegatedChannel {
    epoch: i64,
    policy_version: i64,
    sparkle: bool,
}
