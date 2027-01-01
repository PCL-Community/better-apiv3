use super::{
    App, Reply,
    content::require,
    release_list::{Operation, PlanState},
};
use crate::{
    access::{self, Role},
    identity::Session,
    release::{self, model::Approval},
};
use axum::{
    Extension, Json,
    extract::{Path, Query, State},
};
use chrono::{DateTime, Utc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tokio_postgres::types::Json as DbJson;
use uuid::Uuid;

#[derive(Deserialize)]
pub(super) struct Options {
    #[serde(default)]
    progress: bool,
}

#[derive(Serialize, JsonSchema)]
pub(super) struct ReleaseDetail {
    plan: Option<PlanCard>,
    detail: ReleaseProgress,
    #[serde(flatten)]
    diagnostics: Option<Diagnostics>,
    #[serde(skip_serializing_if = "Option::is_none")]
    approval: Option<Approval>,
}

#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
enum WorkflowState {
    Waiting,
    Running,
    Failed,
    Completed,
    Skipped,
}

#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
enum DestinationKind {
    Apt,
    Rpm,
    Sparkle,
}

#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
enum DestinationState {
    Active,
    Ready,
    Failed,
    Preparing,
}

#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct PlanCard {
    id: Uuid,
    revision: i64,
    version: String,
    version_code: i32,
    channel_id: Uuid,
    channel_name: String,
    scheduled: bool,
    current: bool,
    paused: bool,
    created_at: DateTime<Utc>,
    published_at: Option<DateTime<Utc>>,
    github_published_at: Option<DateTime<Utc>>,
    updated_at: DateTime<Utc>,
    attempt: i32,
    retained: bool,
    command_id: Uuid,
    command_revision: i64,
    state: PlanState,
    stage: Option<PlanState>,
    action: Operation,
    error: Option<String>,
    commit: String,
    repository: String,
    run_id: Option<i64>,
    past_runs: Vec<i64>,
    dispatched: bool,
    destinations: Vec<String>,
    sparkle: bool,
    github: bool,
    mirrors: bool,
    file_count: i64,
    prepared: bool,
    signature_count: i64,
    cancellable: bool,
    retryable: bool,
    follow_ups: Vec<WorkflowRun>,
    follow_up_at: Option<DateTime<Utc>>,
}

#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct WorkflowRun {
    workflow: String,
    state: WorkflowState,
    #[serde(skip_serializing_if = "Option::is_none")]
    run_id: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct ReleaseProgress {
    history: Vec<PlanEvent>,
    assets: Vec<ReleaseAsset>,
    notes: Vec<ReleaseNote>,
    destinations: Vec<Destination>,
    mirror_state: Option<DestinationState>,
}

#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct PlanEvent {
    id: String,
    state: PlanState,
    build_number: i32,
    error: Option<String>,
    run_id: Option<i64>,
    recorded_at: DateTime<Utc>,
    operation: Option<String>,
    signature_count: i64,
}

#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct ReleaseAsset {
    name: String,
    size: i64,
    sha256: String,
    download: bool,
}

#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct ReleaseNote {
    release_id: Uuid,
    locale: String,
    notes_markdown: String,
    updated_at: DateTime<Utc>,
}

#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct Destination {
    destination: DestinationKind,
    arch: Option<String>,
    state: DestinationState,
    publication_id: Option<String>,
    withdrawn: bool,
    error: Option<String>,
}

#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct Diagnostics {
    id: Uuid,
    revision: i64,
    state: PlanState,
    stage: Option<PlanState>,
    error: Option<String>,
    channel: String,
    action: Operation,
    retained: bool,
    paused: bool,
    current: bool,
    attempt: i32,
    updated_at: DateTime<Utc>,
    created_at: DateTime<Utc>,
    published_at: Option<DateTime<Utc>>,
    run: Option<i64>,
    events: Option<Vec<Transition>>,
    files: Vec<BuildFile>,
    follow_ups: Vec<FollowUpJob>,
    effects: Vec<ReleaseEffect>,
}

#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct Transition {
    state: PlanState,
    time: DateTime<Utc>,
    error: Option<String>,
    attempt: i32,
}

#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct BuildFile {
    name: String,
    digest: String,
    bytes: i64,
}

#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct FollowUpJob {
    workflow: String,
    state: String,
    run: Option<i64>,
    error: Option<String>,
}

#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct ReleaseEffect {
    name: String,
    state: String,
    id: Option<String>,
}

pub(super) async fn detail(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path((project, id)): Path<(Uuid, Uuid)>,
    Query(options): Query<Options>,
) -> Reply<ReleaseDetail> {
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    let org = require(&tx, &s, project, Role::Viewer).await?;
    let manage = access::require(&tx, &s, org, Role::Viewer).await?.role >= Role::Maintainer;

    let plan = tx
        .query_opt(include_str!("plans.sql"), &[&project, &id, &manage])
        .await?
        .map(|r| r.try_get::<_, DbJson<PlanCard>>(0))
        .transpose()?
        .map(|v| v.0);

    let detail = tx
        .query_opt(
            include_str!("release-detail.sql"),
            &[&project, &id, &manage],
        )
        .await?
        .ok_or_else(release::missing)?
        .try_get::<_, DbJson<ReleaseProgress>>(0)?
        .0;

    let mut result = ReleaseDetail {
        plan,
        detail,
        diagnostics: None,
        approval: None,
    };

    if manage && !options.progress {
        let row = tx
            .query_opt(include_str!("release-diagnostics.sql"), &[&project, &id])
            .await?
            .ok_or_else(release::missing)?;
        result.approval = Some(release::approval(row.get(0))?);
        result.diagnostics = Some(row.try_get::<_, DbJson<Diagnostics>>(1)?.0);
    }

    tx.commit().await?;
    Ok(Json(result))
}
