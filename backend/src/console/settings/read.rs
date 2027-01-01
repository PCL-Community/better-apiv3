use super::{
    App, Json, Path, Reply, Result, Role, Session, Transaction, Uuid, Value, authorize,
    project_missing,
};
use crate::{content::normalize_locale, http::ApiError};
use axum::{
    Extension,
    extract::{Query, State},
};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::collections::BTreeMap;
use tokio_postgres::types::Json as DbJson;

#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub(in crate::console) enum Visibility {
    Public,
    Private,
}

#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(in crate::console) struct ProjectSummary {
    id: Uuid,
    organization_id: Uuid,
    name: String,
    slug: String,
    visibility: Visibility,
    features: BTreeMap<String, Value>,
    default_locale: String,
    supported_locales: Vec<String>,
    revision: i64,
    created_at: String,
    updated_at: String,
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(in crate::console) struct SettingsChanged {
    pub(super) id: Uuid,
    pub(super) revision: i64,
    pub(super) project: ProjectSummary,
}

#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(in crate::console) struct ChannelSummary {
    id: Uuid,
    organization_id: Uuid,
    project_id: Uuid,
    slug: String,
    name: String,
    revision: i64,
    created_at: String,
    updated_at: String,
}

#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub(in crate::console) enum TargetPlatform {
    Windows,
    Macos,
    Linux,
}

#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub(in crate::console) enum Architecture {
    X64,
    Arm64,
    Universal,
}

#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub(in crate::console) enum TargetDelivery {
    Direct,
    PackageRepo,
}

#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(in crate::console) struct ProjectTarget {
    id: Uuid,
    organization_id: Uuid,
    project_id: Uuid,
    platform: TargetPlatform,
    arch: Architecture,
    package_format: String,
    delivery: TargetDelivery,
    label: Option<String>,
    active: bool,
    created_at: String,
}

#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct Assignment {
    id: Uuid,
    name: String,
    target_ids: Vec<Uuid>,
}

#[derive(Serialize, Deserialize, JsonSchema)]
pub(in crate::console) struct ProjectTargets {
    targets: Vec<ProjectTarget>,
    assignments: Vec<Assignment>,
}

#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub(in crate::console) enum AnnouncementState {
    Draft,
    Published,
    Archived,
}

#[derive(Serialize, Deserialize, JsonSchema)]
struct AnnouncementReference {
    id: Uuid,
    title: String,
    state: AnnouncementState,
}

#[derive(Serialize, Deserialize, JsonSchema)]
struct DraftReference {
    id: Uuid,
    version: String,
    channel: String,
}

#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(in crate::console) struct LocaleUsage {
    announcements: Vec<AnnouncementReference>,
    drafts: Vec<DraftReference>,
    announcement_count: i64,
    draft_count: i64,
}

#[derive(Deserialize)]
pub(super) struct Language {
    locale: String,
    #[serde(default)]
    offset: u32,
}

pub(super) async fn summary(tx: &Transaction<'_>, id: Uuid, org: Uuid) -> Result<ProjectSummary> {
    let row = tx
        .query_opt(
            "SELECT jsonb_build_object(
            'id', id, 'organizationId', organization_id,
            'name', name, 'slug', slug, 'visibility', visibility,
            'features', features, 'defaultLocale', default_locale,
            'supportedLocales', locales, 'revision', settings_revision,
            'createdAt', created_at, 'updatedAt', updated_at
         ) FROM projects WHERE id = $1 AND organization_id = $2",
            &[&id, &org],
        )
        .await?
        .ok_or_else(project_missing)?;

    Ok(row.try_get::<_, DbJson<ProjectSummary>>(0)?.0)
}

pub(super) async fn project(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(id): Path<Uuid>,
) -> Reply<ProjectSummary> {
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    let (org, _) = authorize(&tx, &s, id, Role::Viewer).await?;
    let data = summary(&tx, id, org).await?;
    tx.commit().await?;
    Ok(Json(data))
}

async fn read<T: DeserializeOwned>(c: &App, s: &Session, id: Uuid, sql: &str) -> Reply<T> {
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    let (org, _) = authorize(&tx, s, id, Role::Viewer).await?;
    let row = tx.query_one(sql, &[&id, &org]).await?;
    let data = row.try_get::<_, DbJson<T>>(0)?.0;
    tx.commit().await?;
    Ok(Json(data))
}

pub(super) async fn channels(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(id): Path<Uuid>,
) -> Reply<Vec<ChannelSummary>> {
    read(
        &c,
        &s,
        id,
        "SELECT coalesce(jsonb_agg(jsonb_build_object(
             'id', c.id, 'organizationId', p.organization_id, 'projectId', p.id,
             'name', c.name, 'slug', c.slug, 'revision', p.settings_revision,
             'createdAt', c.created_at, 'updatedAt', c.updated_at
         ) ORDER BY c.created_at, c.id), '[]'::jsonb)
         FROM channels c JOIN projects p ON c.project_id = p.id
         WHERE p.id = $1 AND p.organization_id = $2",
    )
    .await
}

pub(super) async fn targets(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(id): Path<Uuid>,
) -> Reply<ProjectTargets> {
    read(&c,&s,id,
        "SELECT jsonb_build_object(
            'targets', ARRAY(
                SELECT jsonb_build_object(
                    'id', id, 'projectId', project_id, 'organizationId', $2::uuid,
                    'platform', platform, 'arch', arch, 'packageFormat', package_format,
                    'delivery', delivery, 'label', label, 'createdAt', created_at,
                    'active', id IN (SELECT id FROM console_direct_targets WHERE project_id=$1)
                )
                FROM project_targets
                WHERE project_id = $1
                ORDER BY platform, arch, package_format
            ),
            'assignments', ARRAY(
                SELECT jsonb_build_object(
                    'id', c.id, 'name', c.name, 'targetIds', array_agg(pt.target_id ORDER BY pt.target_id)
                )
                FROM policy_targets pt JOIN channels c ON pt.channel_id = c.id
                WHERE pt.project_id = $1 GROUP BY c.id ORDER BY c.name, c.id
            )
        )"
    ).await
}

pub(super) async fn usage(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(id): Path<Uuid>,
    Query(language): Query<Language>,
) -> Reply<LocaleUsage> {
    let locale = normalize_locale(&language.locale).ok_or_else(|| ApiError::invalid("locale"))?;
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    authorize(&tx, &s, id, Role::Maintainer).await?;

    let row = tx
        .query_one(
            "WITH referenced AS NOT MATERIALIZED (
            SELECT a.id, a.state, t.title, a.updated_at
            FROM announcements a JOIN announcement_translations t ON t.announcement_id = a.id
            WHERE a.project_id = $1 AND t.locale = $2
         ), drafts AS NOT MATERIALIZED (
            SELECT d.id, d.version, d.channel_id, d.updated_at
            FROM release_drafts d
            WHERE d.project_id = $1 AND d.translations ? $2
         )
         SELECT jsonb_build_object(
             'announcementCount', (SELECT count(*) FROM referenced),
             'draftCount', (SELECT count(*) FROM drafts),
             'announcements', ARRAY(
                 SELECT jsonb_build_object('id', id, 'title', title, 'state', state)
                 FROM referenced ORDER BY updated_at DESC, id LIMIT 50 OFFSET $3
             ),
             'drafts', ARRAY(
                 SELECT jsonb_build_object('id', d.id, 'version', d.version, 'channel', c.name)
                 FROM drafts d JOIN channels c ON c.id = d.channel_id
                 ORDER BY d.updated_at DESC, d.id LIMIT 50 OFFSET $3
             )
         )",
            &[&id, &locale, &i64::from(language.offset)],
        )
        .await?;
    let data = row.try_get::<_, DbJson<LocaleUsage>>(0)?.0;
    tx.commit().await?;

    Ok(Json(data))
}
