use super::{
    App, Reply,
    content::require,
    listing::{Page, Window},
};
use crate::{access::Role, http::ApiError, identity::Session};
use axum::{
    Extension, Json,
    extract::{Path, Query, State},
};
use chrono::{DateTime, Utc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use tokio_postgres::{Row, Transaction, types::Json as DbJson};
use uuid::Uuid;

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub(super) enum Format {
    Apt,
    Rpm,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
enum RepositoryArch {
    X86_64,
    Aarch64,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct Package {
    id: String,
    format: Format,
    release_id: Option<Uuid>,
    package_name: String,
    package_version: String,
    repo_arch: String,
    file_name: String,
    delete_after_at: Option<DateTime<Utc>>,
    sha256: String,
    size: i64,
    verified_size: i64,
    created_at: DateTime<Utc>,
    #[schemars(extend("enum"=["verified","retired"]))]
    state: String,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct Membership {
    channel_id: Uuid,
    repo_package_id: String,
    package: Package,
    added_at: DateTime<Utc>,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "RepositorySnapshot")]
pub(super) struct Snapshot {
    id: Uuid,
    channel_id: Uuid,
    format: Format,
    repo_arch: Option<RepositoryArch>,
    publication_sequence: i64,
    #[schemars(extend("enum"=["release","renewal","withdrawal","rebuild"]))]
    source: String,
    #[schemars(extend("enum"=["building","verified","awaiting_signature","superseded","rejected"]))]
    state: String,
    valid_until: Option<DateTime<Utc>>,
    unsigned_entry_sha256: Option<String>,
    package_count: i64,
    created_at: DateTime<Utc>,
    published_at: Option<DateTime<Utc>>,
    verified_at: Option<DateTime<Utc>>,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct RepoPointer {
    channel_id: Uuid,
    format: Format,
    repo_arch_key: String,
    apt_component: Option<String>,
    publication_id: Uuid,
    publication: Snapshot,
    revision: i64,
    updated_at: DateTime<Utc>,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct Appcast {
    id: String,
    sha256: String,
    channel_id: Uuid,
    target_id: Option<Uuid>,
    release_id: Uuid,
    #[schemars(extend("enum"=["release","pause","renewal"]))]
    kind: String,
    publication_sequence: i64,
    deployment_sequence: Option<i32>,
    #[schemars(extend("enum"=["draft","awaiting_signature","verified","rejected","superseded"]))]
    state: String,
    expires_at: DateTime<Utc>,
    expired: bool,
    verified_at: Option<DateTime<Utc>>,
    published_at: Option<DateTime<Utc>>,
    created_at: DateTime<Utc>,
    pointer_updated_at: Option<DateTime<Utc>>,
    version: String,
    version_code: i32,
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct Counted<T> {
    #[serde(flatten)]
    page: Page<T>,
    total: i64,
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct Appcasts {
    #[serde(flatten)]
    results: Counted<Appcast>,
    has_any: bool,
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct FeedStatus {
    current: Vec<Appcast>,
    pending: Vec<Appcast>,
    pending_count: i64,
}

#[derive(Serialize, JsonSchema)]
pub(super) struct Pointers {
    items: Vec<RepoPointer>,
}

#[derive(Deserialize)]
pub(super) struct Packages {
    format: Option<String>,
    q: Option<String>,
    cursor: Option<String>,
}

#[derive(Deserialize)]
pub(super) struct Snapshots {
    channel: Option<Uuid>,
    format: Option<String>,
    state: Option<String>,
    cursor: Option<String>,
}

#[derive(Deserialize)]
pub(super) struct Feeds {
    channel: Option<Uuid>,
    state: Option<String>,
    cursor: Option<String>,
}

#[derive(Deserialize)]
pub(super) struct FeedChannel {
    channel: Option<Uuid>,
}

fn validate_format(format: Option<&str>) -> Result<(), ApiError> {
    if format.is_some_and(|x| !matches!(x, "apt" | "rpm")) {
        return Err(ApiError::invalid("format"));
    }
    Ok(())
}

fn total(rows: &[Row]) -> Result<i64, ApiError> {
    Ok(rows
        .first()
        .map(|row| row.try_get(4))
        .transpose()?
        .unwrap_or(0))
}

pub(super) async fn packages(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(project): Path<Uuid>,
    Query(filter): Query<Packages>,
) -> Reply<Counted<Package>> {
    matching_packages(c, s, project, None, filter).await
}

pub(super) async fn memberships(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path((project, channel)): Path<(Uuid, Uuid)>,
    Query(filter): Query<Packages>,
) -> Reply<Counted<Membership>> {
    matching_packages(c, s, project, Some(channel), filter).await
}

async fn matching_packages<T: DeserializeOwned>(
    c: App,
    s: Session,
    project: Uuid,
    channel: Option<Uuid>,
    filter: Packages,
) -> Reply<Counted<T>> {
    validate_format(filter.format.as_deref())?;
    let search = filter.q.as_deref().unwrap_or_default().trim();
    if search.chars().count() > 1024 || search.contains('\0') {
        return Err(ApiError::invalid("q"));
    }
    let window = Window::<String>::new(
        filter.cursor.as_deref(),
        ("packages", project, channel, &filter.format, search),
        50,
    )?;
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    require(&tx, &s, project, Role::Viewer).await?;

    let rows = tx
        .query(
            include_str!("packages.sql"),
            &[
                &project,
                &channel,
                &filter.format,
                &search,
                &window.time,
                &window.id,
                &window.before,
                &window.take(),
            ],
        )
        .await?;
    tx.commit().await?;

    Ok(Json(Counted {
        total: total(&rows)?,
        page: window.collect(rows)?,
    }))
}

async fn snapshots(
    tx: &Transaction<'_>,
    project: Uuid,
    filter: Snapshots,
    live: bool,
) -> Result<(Window, Vec<Row>), ApiError> {
    validate_format(filter.format.as_deref())?;
    if filter.state.as_deref().is_some_and(|value| {
        !matches!(
            value,
            "building" | "verified" | "awaiting_signature" | "superseded" | "rejected"
        )
    }) {
        return Err(ApiError::invalid("state"));
    }

    let window = Window::<Uuid>::new(
        filter.cursor.as_deref(),
        (
            "snapshots",
            project,
            filter.channel,
            &filter.format,
            &filter.state,
        ),
        50,
    )?;
    let limit = (!live).then(|| window.take());
    let rows = tx
        .query(
            include_str!("repositories.sql"),
            &[
                &project,
                &filter.channel,
                &filter.format,
                &filter.state,
                &window.time,
                &window.id,
                &window.before,
                &limit,
                &live,
            ],
        )
        .await?;
    Ok((window, rows))
}

pub(super) async fn publications(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(project): Path<Uuid>,
    Query(filter): Query<Snapshots>,
) -> Reply<Page<Snapshot>> {
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    require(&tx, &s, project, Role::Viewer).await?;
    let (window, rows) = snapshots(&tx, project, filter, false).await?;
    tx.commit().await?;
    Ok(Json(window.collect(rows)?))
}

pub(super) async fn pointers(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path((project, channel)): Path<(Uuid, Uuid)>,
) -> Reply<Pointers> {
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    require(&tx, &s, project, Role::Viewer).await?;
    let filter = Snapshots {
        channel: Some(channel),
        format: None,
        state: None,
        cursor: None,
    };
    let (_, rows) = snapshots(&tx, project, filter, true).await?;
    tx.commit().await?;

    let items = rows
        .iter()
        .map(|r| r.try_get::<_, DbJson<RepoPointer>>(3).map(|row| row.0))
        .collect::<Result<_, _>>()?;
    Ok(Json(Pointers { items }))
}

pub(super) async fn feeds(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(project): Path<Uuid>,
    Query(filter): Query<Feeds>,
) -> Reply<Appcasts> {
    if filter.state.as_deref().is_some_and(|value| {
        !matches!(
            value,
            "draft" | "verified" | "awaiting_signature" | "superseded" | "rejected"
        )
    }) {
        return Err(ApiError::invalid("state"));
    }
    let window = Window::<String>::new(
        filter.cursor.as_deref(),
        ("sparkle", project, filter.channel, &filter.state),
        30,
    )?;
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    require(&tx, &s, project, Role::Viewer).await?;
    let rows = tx
        .query(
            include_str!("sparkle.sql"),
            &[
                &project,
                &filter.channel,
                &filter.state,
                &window.time,
                &window.rank,
                &window.id,
                &window.before,
                &window.take(),
                &"history",
            ],
        )
        .await?;
    let has_any = !rows.is_empty()
        || tx
            .query_opt(
                "SELECT 1 FROM sparkle_publications WHERE project_id=$1 LIMIT 1",
                &[&project],
            )
            .await?
            .is_some();
    tx.commit().await?;

    Ok(Json(Appcasts {
        has_any,
        results: Counted {
            total: total(&rows)?,
            page: window.collect(rows)?,
        },
    }))
}

pub(super) async fn status(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(project): Path<Uuid>,
    Query(filter): Query<FeedChannel>,
) -> Reply<FeedStatus> {
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    require(&tx, &s, project, Role::Viewer).await?;
    let mut status = FeedStatus {
        current: vec![],
        pending: vec![],
        pending_count: 0,
    };

    for (mode, limit) in [("current", None), ("pending", Some(5_i64))] {
        let rows = tx
            .query(
                include_str!("sparkle.sql"),
                &[
                    &project,
                    &filter.channel,
                    &None::<String>,
                    &None::<DateTime<Utc>>,
                    &0_i64,
                    &"",
                    &false,
                    &limit,
                    &mode,
                ],
            )
            .await?;
        let target = if mode == "current" {
            &mut status.current
        } else {
            status.pending_count = total(&rows)?;
            &mut status.pending
        };
        for row in rows {
            target.push(row.try_get::<_, DbJson<Appcast>>(3)?.0);
        }
    }
    tx.commit().await?;
    Ok(Json(status))
}
