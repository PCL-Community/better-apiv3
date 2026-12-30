use super::{ApiError, bad_response, invalid, normalize_locale, valid_slug};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use tokio_postgres::{Row, Transaction};
use url::Url;
use uuid::Uuid;

type Result<T> = std::result::Result<T, ApiError>;

#[derive(Debug, Clone, Copy, Serialize, schemars::JsonSchema)]
pub struct Revision {
    pub id: Uuid,
    pub revision: i64,
    pub source_revision: i64,
}

impl Revision {
    fn read(row: &Row) -> Result<Self> {
        Ok(Self {
            id: row.try_get("id")?,
            revision: row.try_get("revision")?,
            source_revision: row.try_get("source_revision")?,
        })
    }
}

#[derive(Default, Debug, Clone, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(default, deny_unknown_fields)]
#[schemars(rename = "AnnouncementSchedule")]
pub struct Schedule {
    pub pinned: bool,
    pub starts_at: Option<DateTime<Utc>>,
    pub ends_at: Option<DateTime<Utc>>,
    pub channels: Vec<String>,
    pub platforms: Vec<String>,
    pub packages: Vec<String>,
}

impl Schedule {
    fn read(row: &Row) -> Result<Self> {
        Ok(Self {
            pinned: row.try_get("pinned")?,
            starts_at: row.try_get("starts_at")?,
            ends_at: row.try_get("ends_at")?,
            channels: row.try_get("scope_channels")?,
            platforms: row.try_get("scope_platforms")?,
            packages: row.try_get("scope_packages")?,
        })
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq, schemars::JsonSchema)]
#[schemars(rename = "AnnouncementAction")]
pub struct Action {
    pub label: String,
    pub url: String,
}

#[derive(Deserialize, schemars::JsonSchema)]
pub struct Translation {
    pub locale: String,
    pub title: String,
    pub body_markdown: String,
    pub actions: Option<Vec<Action>>,
    pub reviewed: bool,
}

#[derive(Debug, Serialize, schemars::JsonSchema)]
pub struct SavedTranslation {
    pub locale: String,
    pub title: String,
    pub body_markdown: String,
    pub actions: Vec<Action>,
    pub source_revision: i64,
    pub reviewed_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Serialize, schemars::JsonSchema)]
pub struct Announcement {
    pub version: Revision,
    #[schemars(extend("enum" = ["draft", "published", "archived"]))]
    pub state: String,
    pub schedule: Schedule,
    pub published_at: Option<DateTime<Utc>>,
    pub translations: Vec<SavedTranslation>,
}

fn missing_item() -> ApiError {
    ApiError::new(404, "ANNOUNCEMENT_NOT_FOUND", "公告不存在")
}

fn missing_service() -> ApiError {
    ApiError::new(404, "SERVICE_NOT_FOUND", "大厅服务不存在")
}

fn required(value: &str, limit: usize) -> Result<&str> {
    let value = value.trim();
    if !(1..=limit).contains(&value.encode_utf16().count()) || value.contains('\0') {
        return Err(invalid());
    }
    Ok(value)
}

fn actions(input: Vec<Action>) -> Result<Vec<Action>> {
    if input.len() > 3 {
        return Err(invalid());
    }

    input
        .into_iter()
        .map(|action| {
            let url = action.url.trim();

            if !url.starts_with("https://")
                || url.contains('\0')
                || !Url::parse(url).is_ok_and(|url| url.has_host())
            {
                return Err(invalid());
            }

            Ok(Action {
                url: url.to_owned(),
                label: required(&action.label, 40)?.to_owned(),
            })
        })
        .collect()
}

/// Bind content writes to the project locked in the caller's authorized transaction.
/// The caller records the audit event and commits only after the operation succeeds.
pub struct Editor<'a, 'db> {
    tx: &'a Transaction<'db>,
    project: Uuid,
    default: String,
    locales: Vec<String>,
}

impl<'a, 'db> Editor<'a, 'db> {
    pub async fn lock(tx: &'a Transaction<'db>, project: Uuid) -> Result<Self> {
        let row = tx
            .query_opt(
                "SELECT default_locale, locales FROM projects WHERE id = $1 FOR NO KEY UPDATE",
                &[&project],
            )
            .await?
            .ok_or_else(|| ApiError::new(404, "PROJECT_NOT_FOUND", "项目不存在"))?;

        Ok(Self {
            tx,
            project,
            default: row.try_get("default_locale")?,
            locales: row.try_get("locales")?,
        })
    }

    pub async fn set_languages(&mut self, default: &str, locales: &[String]) -> Result<()> {
        let invalid_language =
            || ApiError::new(400, "INVALID_LOCALE_CONFIG", "语言配置无效或有重复");

        if !(1..=100).contains(&locales.len()) {
            return Err(invalid_language());
        }

        let default = normalize_locale(default).ok_or_else(invalid_language)?;
        let locales = locales
            .iter()
            .map(|item| normalize_locale(item))
            .collect::<Option<Vec<_>>>()
            .ok_or_else(invalid_language)?;

        if !locales.contains(&default)
            || locales.iter().collect::<HashSet<_>>().len() != locales.len()
        {
            return Err(invalid_language());
        }

        let removed = self
            .locales
            .iter()
            .filter(|tag| !locales.contains(*tag))
            .cloned()
            .collect::<Vec<_>>();

        if !removed.is_empty()
            && self
                .tx
                .query_opt(
                    "SELECT 1
                     FROM announcements a
                     JOIN announcement_translations t ON t.announcement_id = a.id
                     WHERE a.project_id = $1 AND t.locale = ANY($2)
                     LIMIT 1",
                    &[&self.project, &removed],
                )
                .await?
                .is_some()
        {
            return Err(ApiError::new(409, "LOCALE_IN_USE", "仍有公告使用该语言"));
        }

        if default != self.default {
            self.tx
                .execute(
                    "UPDATE announcements
                     SET source_revision = source_revision + 1, revision = revision + 1,
                         updated_at = statement_timestamp()
                     WHERE project_id = $1",
                    &[&self.project],
                )
                .await?;

            self.tx
                .execute(
                    "UPDATE announcement_translations t
                     SET source_revision = a.source_revision
                     FROM announcements a
                     WHERE t.announcement_id = a.id AND a.project_id = $1 AND t.locale = $2",
                    &[&self.project, &default],
                )
                .await?;
        }

        self.tx
            .execute(
                "UPDATE projects SET default_locale = $2, locales = $3 WHERE id = $1",
                &[&self.project, &default, &locales],
            )
            .await?;

        self.default = default;
        self.locales = locales;

        Ok(())
    }

    fn locale(&self, tag: &str) -> Result<String> {
        normalize_locale(tag)
            .filter(|tag| self.locales.contains(tag))
            .ok_or_else(|| ApiError::new(400, "LOCALE_NOT_SUPPORTED", "项目不支持该语言"))
    }

    async fn validate(&self, settings: &Schedule) -> Result<()> {
        if let (Some(start), Some(end)) = (settings.starts_at, settings.ends_at)
            && start.timestamp_millis() >= end.timestamp_millis()
        {
            return Err(ApiError::new(
                400,
                "INVALID_TIME_WINDOW",
                "结束时间必须晚于开始时间",
            ));
        }

        if settings.channels.len() > 20
            || settings.platforms.len() > 3
            || settings.packages.len() > 20
            || settings.channels.iter().any(|tag| !valid_slug(tag))
            || settings
                .platforms
                .iter()
                .any(|p| !matches!(p.as_str(), "linux" | "macos" | "windows"))
            || settings
                .packages
                .iter()
                .any(|tag| !super::valid_package(tag))
        {
            return Err(invalid());
        }

        if !settings.channels.is_empty() {
            let rows = self
                .tx
                .query(
                    "SELECT slug FROM channels WHERE project_id = $1 AND slug = ANY($2) FOR SHARE",
                    &[&self.project, &settings.channels],
                )
                .await?;

            if settings
                .channels
                .iter()
                .any(|name| !rows.iter().any(|row| row.get::<_, &str>(0) == name))
            {
                return Err(ApiError::new(
                    400,
                    "INVALID_CHANNEL_SCOPE",
                    "指定的频道不存在",
                ));
            }
        }

        Ok(())
    }

    pub async fn create_announcement(&self, settings: &Schedule) -> Result<Revision> {
        self.validate(settings).await?;

        let row = self
            .tx
            .query_one(
                "INSERT INTO announcements (
                     project_id, pinned, starts_at, ends_at,
                     scope_channels, scope_platforms, scope_packages
                 )
                 VALUES ($1, $2, $3, $4, $5, $6, $7)
                 RETURNING id, revision, source_revision",
                &[
                    &self.project,
                    &settings.pinned,
                    &settings.starts_at,
                    &settings.ends_at,
                    &settings.channels,
                    &settings.platforms,
                    &settings.packages,
                ],
            )
            .await?;

        Revision::read(&row)
    }

    pub async fn announcement(&self, id: Uuid) -> Result<Announcement> {
        let row = self
            .tx
            .query_opt(
                "SELECT * FROM announcements WHERE project_id = $1 AND id = $2 FOR UPDATE",
                &[&self.project, &id],
            )
            .await?
            .ok_or_else(missing_item)?;

        let rows = self
            .tx
            .query(
                "SELECT *
                 FROM announcement_translations
                 WHERE announcement_id = $1
                 ORDER BY locale",
                &[&id],
            )
            .await?;
        let mut translations = Vec::with_capacity(rows.len());

        for t in rows {
            translations.push(SavedTranslation {
                locale: t.try_get("locale")?,
                title: t.try_get("title")?,
                body_markdown: t.try_get("body_markdown")?,
                actions: serde_json::from_value(t.try_get::<_, Value>("actions")?)
                    .map_err(|_| bad_response())?,
                reviewed_at: t.try_get("reviewed_at")?,
                source_revision: t.try_get("source_revision")?,
            });
        }

        Ok(Announcement {
            version: Revision::read(&row)?,
            schedule: Schedule::read(&row)?,
            state: row.try_get("state")?,
            published_at: row.try_get("published_at")?,
            translations,
        })
    }

    async fn current(&self, id: Uuid, expected: i64) -> Result<Announcement> {
        let item = self.announcement(id).await?;

        if item.version.revision != expected {
            return Err(ApiError::new(
                409,
                "ROW_VERSION_CONFLICT",
                "公告已被修改，请刷新后重试",
            ));
        }

        Ok(item)
    }

    fn protect_last(&self, item: &Announcement, locale: &str) -> Result<()> {
        if item.state == "published"
            && !item.translations.iter().any(|t| {
                t.locale != locale && self.locales.contains(&t.locale) && t.reviewed_at.is_some()
            })
        {
            return Err(ApiError::new(
                409,
                "DEFAULT_LOCALE_REQUIRED",
                "已发布的公告至少需要保留一种已审核的译文",
            ));
        }

        Ok(())
    }

    async fn save_translation(&self, item: &Announcement, translation: Translation) -> Result<i64> {
        let target = self.locale(&translation.locale)?;

        if !translation.reviewed {
            self.protect_last(item, &target)?;
        }

        let title = required(&translation.title, 120)?;
        let body = required(&translation.body_markdown, 20000)?;
        let existing = item.translations.iter().find(|t| t.locale == target);
        let actions = match translation.actions {
            Some(input) => actions(input)?,
            None => existing.map(|t| t.actions.clone()).unwrap_or_default(),
        };

        let source_changed = target == self.default
            && existing.is_none_or(|t| {
                t.title != title || t.body_markdown != body || t.actions != actions
            });
        let source = item.version.source_revision + i64::from(source_changed);
        let actions = serde_json::to_value(actions).map_err(|_| invalid())?;

        self.tx
            .execute(
                "INSERT INTO announcement_translations (
                     announcement_id, locale, title, body_markdown,
                     actions, source_revision, reviewed_at
                 )
                 VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $7 THEN statement_timestamp() END)
                 ON CONFLICT (announcement_id, locale) DO UPDATE
                 SET title = EXCLUDED.title,
                     body_markdown = EXCLUDED.body_markdown,
                     actions = EXCLUDED.actions,
                     source_revision = EXCLUDED.source_revision,
                     reviewed_at = EXCLUDED.reviewed_at,
                     updated_at = statement_timestamp()",
                &[
                    &item.version.id,
                    &target,
                    &title,
                    &body,
                    &actions,
                    &source,
                    &translation.reviewed,
                ],
            )
            .await?;

        Ok(source)
    }

    async fn revise(&self, id: Uuid, source: i64, schedule: &Schedule) -> Result<Revision> {
        let row = self
            .tx
            .query_one(
                "UPDATE announcements
                 SET pinned = $3, starts_at = $4, ends_at = $5,
                     scope_channels = $6, scope_platforms = $7, scope_packages = $8,
                     source_revision = $9, revision = revision + 1,
                     updated_at = statement_timestamp()
                 WHERE project_id = $1 AND id = $2
                 RETURNING id, revision, source_revision",
                &[
                    &self.project,
                    &id,
                    &schedule.pinned,
                    &schedule.starts_at,
                    &schedule.ends_at,
                    &schedule.channels,
                    &schedule.platforms,
                    &schedule.packages,
                    &source,
                ],
            )
            .await?;

        Revision::read(&row)
    }

    pub async fn save_announcement(
        &self,
        id: Uuid,
        expected: i64,
        settings: Option<&Schedule>,
        translation: Option<Translation>,
    ) -> Result<Revision> {
        let item = self.current(id, expected).await?;

        if let Some(settings) = settings {
            self.validate(settings).await?;
        } else if translation.is_none() {
            return Err(invalid());
        }

        let source = if let Some(translation) = translation {
            self.save_translation(&item, translation).await?
        } else {
            item.version.source_revision
        };

        self.revise(id, source, settings.unwrap_or(&item.schedule))
            .await
    }

    pub async fn copy_default(&self, id: Uuid, expected: i64, locale: &str) -> Result<Revision> {
        let item = self.current(id, expected).await?;
        let locale = self.locale(locale)?;

        if locale == self.default {
            return Err(ApiError::new(400, "INVALID_LOCALE", "默认语言不需要复制"));
        }

        let default = item
            .translations
            .iter()
            .find(|t| t.locale == self.default)
            .ok_or_else(|| ApiError::new(409, "DEFAULT_LOCALE_REQUIRED", "默认语言翻译不存在"))?;

        let copy = Translation {
            locale,
            title: default.title.clone(),
            body_markdown: default.body_markdown.clone(),
            actions: Some(default.actions.clone()),
            reviewed: false,
        };

        let source = self.save_translation(&item, copy).await?;

        self.revise(id, source, &item.schedule).await
    }

    pub async fn remove_translation(
        &self,
        id: Uuid,
        expected: i64,
        locale: &str,
    ) -> Result<Revision> {
        let item = self.current(id, expected).await?;
        let locale = self.locale(locale)?;

        if locale == self.default {
            return Err(ApiError::new(
                409,
                "DEFAULT_LOCALE_REQUIRED",
                "默认语言翻译不能删除",
            ));
        }

        if !item.translations.iter().any(|t| t.locale == locale) {
            return Err(ApiError::new(404, "TRANSLATION_NOT_FOUND", "翻译不存在"));
        }

        self.protect_last(&item, &locale)?;

        self.tx
            .execute(
                "DELETE FROM announcement_translations WHERE announcement_id = $1 AND locale = $2",
                &[&id, &locale],
            )
            .await?;

        self.revise(id, item.version.source_revision, &item.schedule)
            .await
    }

    pub async fn publish(&self, id: Uuid, expected: i64) -> Result<Revision> {
        let item = self.current(id, expected).await?;

        if !item
            .translations
            .iter()
            .any(|t| t.locale == self.default && t.reviewed_at.is_some())
        {
            return Err(ApiError::new(
                422,
                "DEFAULT_LOCALE_REQUIRED",
                "请先审核默认语言的公告内容",
            ));
        }

        let row = self
            .tx
            .query_one(
                "UPDATE announcements
                 SET state = 'published',
                     published_at = coalesce(published_at, statement_timestamp()),
                     revision = revision + 1, updated_at = statement_timestamp()
                 WHERE project_id = $1 AND id = $2
                 RETURNING id, revision, source_revision",
                &[&self.project, &id],
            )
            .await?;

        Revision::read(&row)
    }

    pub async fn archive(&self, id: Uuid, expected: i64) -> Result<Revision> {
        self.current(id, expected).await?;

        let row = self
            .tx
            .query_one(
                "UPDATE announcements
                 SET state = 'archived', revision = revision + 1,
                     updated_at = statement_timestamp()
                 WHERE project_id = $1 AND id = $2
                 RETURNING id, revision, source_revision",
                &[&self.project, &id],
            )
            .await?;

        Revision::read(&row)
    }

    pub async fn delete_draft(&self, id: Uuid, expected: i64) -> Result<()> {
        if self.current(id, expected).await?.state != "draft" {
            return Err(ApiError::new(
                409,
                "ANNOUNCEMENT_NOT_DRAFT",
                "只有草稿可以删除",
            ));
        }

        self.tx
            .execute(
                "DELETE FROM announcements WHERE project_id = $1 AND id = $2",
                &[&self.project, &id],
            )
            .await?;

        Ok(())
    }
}

#[derive(Debug, Serialize, Deserialize, schemars::JsonSchema)]
pub struct ServiceSettings {
    pub name: String,
    pub critical: bool,
    pub maintenance: bool,
    pub stale_after_seconds: i32,
}

impl ServiceSettings {
    fn validate(&self) -> Result<&str> {
        if !(10..=3600).contains(&self.stale_after_seconds) {
            return Err(invalid());
        }
        required(&self.name, 80)
    }
}

#[derive(Debug, Serialize, schemars::JsonSchema)]
pub struct LobbyService {
    pub id: Uuid,
    pub slug: String,
    pub settings: ServiceSettings,
}

#[derive(Debug, Serialize, schemars::JsonSchema)]
pub struct Credential {
    pub id: Uuid,
    pub token_prefix: String,
    pub created_at: DateTime<Utc>,
    pub expires_at: Option<DateTime<Utc>>,
    pub revoked_at: Option<DateTime<Utc>>,
    pub last_used_at: Option<DateTime<Utc>>,
}

pub struct IssuedCredential {
    pub id: Uuid,
    pub token: String,
}

impl Editor<'_, '_> {
    pub async fn services(&self) -> Result<Vec<LobbyService>> {
        let rows = self
            .tx
            .query(
                "SELECT * FROM lobby_services WHERE project_id = $1 ORDER BY created_at, id",
                &[&self.project],
            )
            .await?;

        rows.iter()
            .map(|row| {
                Ok(LobbyService {
                    id: row.try_get("id")?,
                    slug: row.try_get("slug")?,
                    settings: ServiceSettings {
                        name: row.try_get("name")?,
                        critical: row.try_get("critical")?,
                        maintenance: row.try_get("maintenance")?,
                        stale_after_seconds: row.try_get("stale_after_seconds")?,
                    },
                })
            })
            .collect()
    }

    pub async fn create_service(&self, slug: &str, settings: &ServiceSettings) -> Result<Uuid> {
        let slug = slug.trim();
        let name = settings.validate()?;

        if !valid_slug(slug) {
            return Err(invalid());
        }

        let row = self
            .tx
            .query_opt(
                "INSERT INTO lobby_services (
                     project_id, slug, name, critical, maintenance, stale_after_seconds
                 )
                 VALUES ($1, $2, $3, $4, $5, $6)
                 ON CONFLICT (project_id, slug) DO NOTHING
                 RETURNING id",
                &[
                    &self.project,
                    &slug,
                    &name,
                    &settings.critical,
                    &settings.maintenance,
                    &settings.stale_after_seconds,
                ],
            )
            .await?
            .ok_or_else(|| ApiError::new(409, "SERVICE_EXISTS", "服务标识已存在"))?;

        Ok(row.try_get("id")?)
    }

    pub async fn update_service(&self, id: Uuid, settings: &ServiceSettings) -> Result<()> {
        let name = settings.validate()?;

        if self
            .tx
            .execute(
                "UPDATE lobby_services
                 SET name = $3, critical = $4, maintenance = $5, stale_after_seconds = $6
                 WHERE project_id = $1 AND id = $2",
                &[
                    &self.project,
                    &id,
                    &name,
                    &settings.critical,
                    &settings.maintenance,
                    &settings.stale_after_seconds,
                ],
            )
            .await?
            == 0
        {
            return Err(missing_service());
        }

        Ok(())
    }

    pub async fn delete_service(&self, id: Uuid) -> Result<()> {
        if self
            .tx
            .execute(
                "DELETE FROM lobby_services WHERE project_id = $1 AND id = $2",
                &[&self.project, &id],
            )
            .await?
            == 0
        {
            return Err(missing_service());
        }

        Ok(())
    }

    async fn require_service(&self, service: Uuid) -> Result<()> {
        self.tx
            .query_opt(
                "SELECT id FROM lobby_services WHERE project_id = $1 AND id = $2 FOR KEY SHARE",
                &[&self.project, &service],
            )
            .await?
            .ok_or_else(missing_service)?;

        Ok(())
    }

    pub async fn credentials(&self, service: Uuid) -> Result<Vec<Credential>> {
        self.require_service(service).await?;

        let rows = self
            .tx
            .query(
                "SELECT id, token_prefix, created_at, expires_at, revoked_at, last_used_at
                 FROM lobby_credentials
                 WHERE service_id = $1
                 ORDER BY created_at DESC, id DESC",
                &[&service],
            )
            .await?;

        rows.iter()
            .map(|row| {
                Ok(Credential {
                    id: row.try_get("id")?,
                    token_prefix: row.try_get("token_prefix")?,
                    created_at: row.try_get("created_at")?,
                    expires_at: row.try_get("expires_at")?,
                    revoked_at: row.try_get("revoked_at")?,
                    last_used_at: row.try_get("last_used_at")?,
                })
            })
            .collect()
    }

    pub async fn issue_credential(
        &self,
        service: Uuid,
        expires_at: Option<DateTime<Utc>>,
    ) -> Result<IssuedCredential> {
        self.require_service(service).await?;
        let mut bytes = [0; 32];
        openssl::rand::rand_bytes(&mut bytes).map_err(|_| bad_response())?;
        let token = format!("lobby_{}", URL_SAFE_NO_PAD.encode(bytes));
        let digest = Sha256::digest(token.as_bytes()).to_vec();

        let row = self
            .tx
            .query_opt(
                "INSERT INTO lobby_credentials (
                     service_id, token_prefix, token_digest, expires_at
                 )
                 SELECT $1, $2, $3, $4
                 WHERE $4::timestamptz IS NULL OR $4 > clock_timestamp()
                 RETURNING id",
                &[&service, &&token[..12], &digest, &expires_at],
            )
            .await?
            .ok_or_else(|| ApiError::new(400, "INVALID_EXPIRY", "凭证过期时间必须晚于当前时间"))?;

        Ok(IssuedCredential {
            id: row.try_get("id")?,
            token,
        })
    }

    pub async fn revoke_credential(&self, service: Uuid, credential: Uuid) -> Result<()> {
        self.require_service(service).await?;

        if self
            .tx
            .execute(
                "UPDATE lobby_credentials
                 SET revoked_at = coalesce(revoked_at, statement_timestamp())
                 WHERE service_id = $1 AND id = $2",
                &[&service, &credential],
            )
            .await?
            == 0
        {
            return Err(ApiError::new(404, "CREDENTIAL_NOT_FOUND", "凭证不存在"));
        }

        Ok(())
    }
}
