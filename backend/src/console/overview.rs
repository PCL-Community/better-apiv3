use super::{
    distribution_lists::Format,
    release_list::PlanState,
    settings::read::{AnnouncementState, TargetPlatform},
};
use crate::{access::Role, content::lobby::Health};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Serialize, JsonSchema)]
pub(super) struct OrganizationSummary {
    pub id: Uuid,
    pub name: String,
    pub slug: String,
    pub role: Role,
    pub policy_version: i64,
    pub project_count: i64,
    pub member_count: i64,
    pub rule_count: i64,
    pub projects: Vec<ProjectCard>,
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct ProjectCard {
    pub id: Uuid,
    pub slug: String,
    pub name: String,
    pub default_locale: String,
    pub locale_count: i32,
    pub updated_at: chrono::DateTime<chrono::Utc>,
}

#[derive(Serialize, JsonSchema)]
pub(super) struct ProjectOverview {
    #[serde(flatten)]
    pub statistics: ProjectStatistics,
    pub role: Role,
    pub lobby: Health,
}

#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(untagged, rename_all_fields = "camelCase", deny_unknown_fields)]
enum RecentRelease {
    Release {
        id: Uuid,
        created_at: String,
        version: String,
        version_code: i64,
        channel_name: String,
        state: PlanState,
        file_count: i64,
    },
    Draft {
        id: Uuid,
        created_at: String,
        version: String,
        channel_name: String,
    },
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct ProjectStatistics {
    #[serde(rename = "organization_id")]
    organization_id: Uuid,
    connected: bool,
    direct_platforms: Vec<TargetPlatform>,
    channels: Vec<OverviewChannel>,
    repo_configs: Vec<OverviewRepository>,
    sparkle_config: Option<OverviewFeed>,
    pending_releases: i64,
    ready_releases: i64,
    total_releases: i64,
    failed_releases: i64,
    total_artifacts: i64,
    verified_artifacts: i64,
    releases: Vec<RecentRelease>,
    announcements: Vec<RecentAnnouncement>,
    total_announcements: i64,
    published: i64,
    draft_announcements: i64,
    active_keys: Vec<OverviewKey>,
    mirrors: Vec<OverviewMirror>,
    publications: Vec<OverviewPublication>,
    packages: Vec<PackageCount>,
    latest_sparkle_publication: Option<OverviewAppcast>,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct OverviewChannel {
    id: Uuid,
    slug: String,
    name: String,
    enabled: bool,
    scheduled: bool,
    busy: bool,
    head: Option<ChannelHead>,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct ChannelHead {
    release_id: Uuid,
    version: String,
    published_at: Option<String>,
    paused: bool,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct OverviewRepository {
    format: Format,
    enabled: bool,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct OverviewFeed {
    enabled: bool,
    bundle_identifier: String,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct RecentAnnouncement {
    id: Uuid,
    title: Option<String>,
    state: AnnouncementState,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct OverviewKey {
    #[schemars(extend("enum"=["sparkle_feed","sparkle_archive","apt_repo","rpm_repo","rpm_package"]))]
    usage: String,
    scheme: String,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct OverviewMirror {
    enabled: bool,
    required: bool,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct OverviewPublication {
    format: Format,
    state: String,
    valid_until: Option<String>,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct PackageCount {
    format: Format,
    total: i64,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct OverviewAppcast {
    state: String,
    expires_at: String,
}
