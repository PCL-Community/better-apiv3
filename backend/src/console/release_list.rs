use super::{
    App, Reply,
    content::require,
    listing::{Page, Window},
};
use crate::{
    access::{self, Role},
    http::ApiError,
    identity::Session,
};
use axum::{
    Extension, Json,
    extract::{Path, Query, State},
};
use chrono::{DateTime, Utc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub(super) enum PlanState {
    Queued,
    Dispatching,
    Building,
    Mirroring,
    Preparing,
    Distributing,
    Releasing,
    Signing,
    Activating,
    Published,
    Failed,
    Uncertain,
    Cancelled,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub(super) enum Operation {
    Publish,
    Pause,
    Renew,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(
    tag = "kind",
    rename_all = "lowercase",
    rename_all_fields = "camelCase"
)]
enum ReleaseItem {
    Draft {
        id: Uuid,
        version: String,
        channel_id: Uuid,
        channel_name: String,
        created_at: DateTime<Utc>,
    },
    Plan {
        id: Uuid,
        version: String,
        channel_id: Uuid,
        channel_name: String,
        created_at: DateTime<Utc>,
        published_at: Option<DateTime<Utc>>,
        commit: String,
        state: PlanState,
        operation: Operation,
        current: bool,
        paused: bool,
        file_count: i64,
    },
}

#[derive(Serialize, JsonSchema)]
struct ChannelFilter {
    id: Uuid,
    name: String,
    scheduled: bool,
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct ReleaseList {
    #[serde(flatten)]
    page: Page<ReleaseItem>,
    channels: Vec<ChannelFilter>,
    has_any: bool,
    has_active: bool,
}

#[derive(Deserialize)]
pub(super) struct Filter {
    channel: Option<Uuid>,
    cursor: Option<String>,
    scope: Option<String>,
    state: Option<String>,
    q: Option<String>,
    limit: Option<u8>,
}

pub(super) async fn list(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(project): Path<Uuid>,
    Query(filter): Query<Filter>,
) -> Reply<ReleaseList> {
    let state = filter.state.as_deref().unwrap_or("all");
    if !matches!(
        state,
        "all" | "draft" | "processing" | "published" | "cancelled" | "failed"
    ) {
        return Err(ApiError::invalid("state"));
    }
    let scope = filter.scope.as_deref().unwrap_or("all");
    if !matches!(scope, "all" | "plans") {
        return Err(ApiError::invalid("scope"));
    }
    let limit = usize::from(filter.limit.unwrap_or(50));
    if !(1..=100).contains(&limit) {
        return Err(ApiError::invalid("limit"));
    }
    let q = filter.q.as_deref().unwrap_or("").trim();
    if q.chars().count() > 256 || q.contains('\0') {
        return Err(ApiError::invalid("q"));
    }

    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    let org = require(&tx, &s, project, Role::Viewer).await?;
    let role = access::require(&tx, &s, org, Role::Viewer).await?.role;
    let manage = role >= Role::Maintainer;
    let drafts = manage && scope == "all";
    let window = Window::<Uuid>::new(
        filter.cursor.as_deref(),
        (
            "releases",
            project,
            role.as_str(),
            scope,
            filter.channel,
            state,
            q,
            limit,
        ),
        limit,
    )?;
    let mut channels = Vec::new();
    let mut has_any = false;
    let mut has_active = false;
    for row in tx
        .query(
            include_str!("release-filters.sql"),
            &[&project, &manage, &drafts, &filter.channel, &q],
        )
        .await?
    {
        let visible: bool = row.try_get(3)?;
        has_any |= visible;
        has_active |= row.try_get::<_, bool>(4)?;
        if manage || visible {
            channels.push(ChannelFilter {
                id: row.try_get(0)?,
                name: row.try_get(1)?,
                scheduled: row.try_get(2)?,
            });
        }
    }

    let rows = tx
        .query(
            include_str!("release-list.sql"),
            &[
                &project,
                &manage,
                &drafts,
                &filter.channel,
                &state,
                &q,
                &window.time,
                &window.rank,
                &window.id,
                &window.before,
                &window.take(),
            ],
        )
        .await?;
    let page = window.collect(rows)?;
    has_any |= !page.items.is_empty();

    tx.commit().await?;
    Ok(Json(ReleaseList {
        page,
        channels,
        has_any,
        has_active,
    }))
}
