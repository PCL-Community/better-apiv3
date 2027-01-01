mod transport;

use crate::{
    config::WorkerConfig,
    http::ApiError,
    jobs::{self, Lease, Outcome, Priority, Task},
    storage::{Object, Store},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use deadpool_postgres::Pool;
use openssl::{
    rand::rand_bytes,
    symm::{Cipher, decrypt_aead, encrypt_aead},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{env, time::Duration};
use tokio_postgres::{GenericClient, Transaction};
use url::Url;
use uuid::Uuid;

type Result<T> = std::result::Result<T, ApiError>;

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
#[schemars(rename = "MirrorSettings")]
pub struct Settings {
    pub name: String,
    pub mode: String,
    pub public_url: String,
    pub endpoint: Option<String>,
    pub host_key: Option<String>,
    pub username: Option<String>,
    pub password: Option<String>,
    pub required: bool,
    pub enabled: bool,
    pub priority: i32,
    pub group: String,
}

fn invalid() -> ApiError {
    ApiError::new(400, "MIRROR_URL_INVALID", "请检查镜像地址")
}

fn secret_error() -> ApiError {
    ApiError::new(
        503,
        "MIRROR_CREDENTIALS",
        "无法读取镜像凭据，请检查加密密钥",
    )
}

fn changed() -> ApiError {
    ApiError::new(409, "ROW_VERSION_CONFLICT", "镜像配置已变化，请刷新后重试")
}

fn unavailable() -> ApiError {
    ApiError::new(503, "MIRROR_UNAVAILABLE", "无法验证镜像文件")
}

fn key() -> Result<Vec<u8>> {
    let k = env::var("APIV3_MIRROR_KEY")
        .ok()
        .and_then(|s| hex::decode(s).ok())
        .filter(|x| x.len() == 32)
        .ok_or_else(secret_error)?;

    Ok(k)
}

fn seal(bind: &str, credential: &str) -> Result<Vec<u8>> {
    let mut iv = [0u8; 12];
    let mut tag = [0; 16];
    rand_bytes(&mut iv).map_err(|_| secret_error())?;

    let data = encrypt_aead(
        Cipher::aes_256_gcm(),
        &key()?,
        Some(&iv),
        bind.as_bytes(),
        credential.as_bytes(),
        &mut tag,
    )
    .map_err(|_| secret_error())?;

    Ok([iv.as_slice(), &tag, &data].concat())
}

fn open(bind: &str, data: &[u8]) -> Result<String> {
    if data.len() < 28 {
        return Err(secret_error());
    }

    let bytes = decrypt_aead(
        Cipher::aes_256_gcm(),
        &key()?,
        Some(&data[..12]),
        bind.as_bytes(),
        &data[28..],
        &data[12..28],
    )
    .map_err(|_| secret_error())?;

    String::from_utf8(bytes).map_err(|_| secret_error())
}

fn address(value: &str, scheme: &str) -> Result<Url> {
    let url = Url::parse(value).map_err(|_| invalid())?;
    let host = url.host_str().ok_or_else(invalid)?;

    if value.len() > 500
        || url.scheme() != scheme
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || !host.contains('.')
        || host.ends_with(".local")
        || host.ends_with(".localhost")
        || host.contains(':')
        || host
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| !transport::public(ip))
        || !url
            .path()
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-._~/".contains(&b))
        || host
            .bytes()
            .any(|b| !b.is_ascii_alphanumeric() && !b".-".contains(&b))
        || url.port() == Some(0)
    {
        return Err(invalid());
    }

    Ok(url)
}

impl Settings {
    fn check(&self) -> Result<()> {
        if !(1..=80).contains(&self.name.trim().chars().count())
            || self.name.contains(char::is_control)
            || !(0..=10000).contains(&self.priority)
            || !(1..=32).contains(&self.group.len())
            || self.group.starts_with('-')
            || !self
                .group
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        {
            return Err(ApiError::invalid("mirror"));
        }

        address(&self.public_url, "https")?;

        match self.mode.as_str() {
            "http"
                if self.endpoint.is_none()
                    && self.username.is_none()
                    && self.password.is_none()
                    && self.host_key.is_none() => {}
            "ftps" | "sftp" => {
                address(self.endpoint.as_deref().ok_or_else(invalid)?, &self.mode)?;

                if self.mode == "sftp" {
                    let k = self
                        .host_key
                        .as_deref()
                        .ok_or_else(|| ApiError::invalid("hostKey"))?;

                    if STANDARD.decode(k).map_or(true, |x| x.len() != 32) {
                        return Err(ApiError::invalid("hostKey"));
                    }
                } else if self.host_key.is_some() {
                    return Err(ApiError::invalid("hostKey"));
                }
            }
            _ => return Err(invalid()),
        }

        Ok(())
    }

    fn credential(&self, id: Uuid, may_reuse: bool) -> Result<Option<Vec<u8>>> {
        if self.mode == "http" {
            return Ok(None);
        }

        match (&self.username, &self.password) {
            (None, None) if may_reuse => Ok(None),
            (Some(u), Some(p))
                if !u.is_empty()
                    && !u.contains(':')
                    && !p.is_empty()
                    && u.len() <= 256
                    && p.len() <= 2048
                    && !u.contains(char::is_control)
                    && !p.contains(char::is_control) =>
            {
                let endpoint = self.endpoint.as_deref().ok_or_else(invalid)?;
                Ok(Some(seal(
                    &format!("{id}:{endpoint}"),
                    &format!("{u}:{p}"),
                )?))
            }
            _ => Err(ApiError::invalid("credentials")),
        }
    }
}

#[derive(Debug, serde::Deserialize, serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "lowercase")]
enum MirrorMode {
    Sftp,
    Ftps,
    Http,
}

#[derive(Debug, serde::Deserialize, serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct Mirrors {
    items: Vec<Mirror>,
}

#[derive(Debug, serde::Deserialize, serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
struct Mirror {
    id: Uuid,
    name: String,
    mode: MirrorMode,
    endpoint: Option<String>,
    public_url: String,
    host_key: Option<String>,
    group: String,
    priority: i32,
    required: bool,
    enabled: bool,
    has_credentials: bool,
    revision: i64,
    ready: i64,
    total: i64,
    tasks: Vec<MirrorTask>,
}

#[derive(Debug, serde::Deserialize, serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
struct MirrorTask {
    id: Uuid,
    state: jobs::JobState,
    progress: i16,
    error: Option<String>,
    digest: String,
    updated_at: chrono::DateTime<chrono::Utc>,
}

pub(crate) async fn list(tx: &Transaction<'_>, project: Uuid) -> Result<Mirrors> {
    let items = tx
        .query(
            r#"
                SELECT jsonb_build_object(
                    'id', m.id,
                    'name', name,
                    'mode', mode,
                    'endpoint', endpoint,
                    'publicUrl', public_url,
                    'hostKey', host_key,
                    'group', group_name,
                    'priority', priority,
                    'required', required,
                    'enabled', enabled,
                    'hasCredentials', credential IS NOT NULL,
                    'revision', revision,
                    'ready', (
                        SELECT count(*) FROM mirror_files f
                        WHERE f.mirror_id = m.id AND f.generation = m.generation
                          AND available_until > clock_timestamp()
                    ),
                    'total', (
                        SELECT count(*) FROM mirror_files f
                        WHERE f.mirror_id = m.id AND f.generation = m.generation
                    ),
                    'tasks', coalesce((
                        SELECT jsonb_agg(x)
                        FROM (
                            SELECT j.id, j.state, j.progress, j.error_code AS error,
                                   o.digest, j.updated_at AS "updatedAt"
                            FROM mirror_files f
                            JOIN jobs j ON j.id = f.job_id
                            JOIN storage_objects o ON o.id = f.object_id
                            WHERE f.mirror_id = m.id AND f.generation = m.generation
                            ORDER BY (j.state = 'succeeded'), j.updated_at DESC
                            LIMIT 50
                        ) x
                    ), '[]')
                )
                FROM mirrors m
                WHERE project_id = $1
                ORDER BY priority, name
            "#,
            &[&project],
        )
        .await?
        .iter()
        .map(|r| {
            r.try_get::<_, tokio_postgres::types::Json<Mirror>>(0)
                .map(|item| item.0)
        })
        .collect::<std::result::Result<_, _>>()?;

    Ok(Mirrors { items })
}

pub async fn probe(public: &str) -> Result<u16> {
    let url = address(public, "https")?;
    transport::probe(&url).await
}

pub async fn save(
    tx: &Transaction<'_>,
    project: Uuid,
    id: Uuid,
    revision: i64,
    settings: &Settings,
) -> Result<()> {
    settings.check()?;

    let prev = tx
        .query_opt(
            "SELECT endpoint, host_key, mode, enabled, public_url, revision
             FROM mirrors
             WHERE project_id = $1 AND id = $2
             FOR UPDATE",
            &[&project, &id],
        )
        .await?;

    if prev.as_ref().map_or(0, |p| p.get::<_, i64>("revision")) != revision {
        return Err(changed());
    }

    let same = prev.as_ref().is_some_and(|r| {
        r.get::<_, Option<&str>>("endpoint") == settings.endpoint.as_deref()
            && r.get::<_, Option<&str>>("host_key") == settings.host_key.as_deref()
            && r.get::<_, &str>("mode") == settings.mode
    });
    let encrypted = settings.credential(id, same)?;
    let public = settings.public_url.trim_end_matches('/');
    let reset = !same
        || encrypted.is_some()
        || prev.as_ref().is_some_and(|r| {
            r.get::<_, bool>("enabled") != settings.enabled
                || r.get::<_, &str>("public_url") != public
        });

    let credential = if settings.mode != "http" && encrypted.is_none() {
        tx.query_one("SELECT credential FROM mirrors WHERE id = $1", &[&id])
            .await?
            .get(0)
    } else {
        encrypted
    };

    let result = tx
        .execute(
            "INSERT INTO mirrors (
                 id, project_id, name, mode, public_url, endpoint, host_key, credential,
                 priority, group_name, required, enabled
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
             ON CONFLICT (id) DO UPDATE
             SET name = $3,
                 mode = $4,
                 public_url = $5,
                 endpoint = $6,
                 host_key = $7,
                 credential = $8,
                 priority = $9,
                 group_name = $10,
                 required = $11,
                 enabled = $12,
                 revision = mirrors.revision + 1,
                 generation = mirrors.generation + CASE WHEN $13 THEN 1 ELSE 0 END
             WHERE mirrors.project_id = $2 AND mirrors.revision = $14",
            &[
                &id,
                &project,
                &settings.name.trim(),
                &settings.mode,
                &public,
                &settings.endpoint,
                &settings.host_key,
                &credential,
                &settings.priority,
                &settings.group,
                &settings.required,
                &settings.enabled,
                &reset,
                &revision,
            ],
        )
        .await;

    match result {
        Err(err) if err.code() == Some(&tokio_postgres::error::SqlState::UNIQUE_VIOLATION) => {
            return Err(ApiError::new(409, "MIRROR_EXISTS", "镜像名称已存在"));
        }
        Err(err) => return Err(err.into()),
        Ok(0) => return Err(changed()),
        _ => {}
    }

    if reset && prev.is_some() {
        invalidate(tx, id).await?;
    }

    Ok(())
}

async fn invalidate(tx: &Transaction<'_>, id: Uuid) -> Result<()> {
    tx.execute(
        "UPDATE jobs
         SET state = 'cancelled',
             lease = NULL,
             lease_until = NULL,
             error_code = 'MIRROR_CHANGED'
         WHERE id IN (SELECT job_id FROM mirror_files WHERE mirror_id = $1)
           AND state IN ('running', 'queued', 'retrying')",
        &[&id],
    )
    .await?;

    tx.execute("DELETE FROM mirror_files WHERE mirror_id = $1", &[&id])
        .await?;

    Ok(())
}

pub async fn remove(tx: &Transaction<'_>, project: Uuid, id: Uuid, revision: i64) -> Result<()> {
    tx.query_opt(
        "SELECT id
         FROM mirrors
         WHERE project_id = $1 AND id = $2 AND revision = $3
         FOR UPDATE",
        &[&project, &id, &revision],
    )
    .await?
    .ok_or_else(changed)?;

    invalidate(tx, id).await?;
    tx.execute("DELETE FROM mirrors WHERE id = $1", &[&id])
        .await?;

    Ok(())
}

pub async fn schedule(
    tx: &Transaction<'_>,
    config: &WorkerConfig,
    project: Uuid,
    mirror: Uuid,
    obj: &Object,
    force: bool,
) -> Result<Uuid> {
    tx.query_one(
        "SELECT id FROM projects WHERE id = $1 FOR NO KEY UPDATE",
        &[&project],
    )
    .await?;

    let row = tx
        .query_opt(
            "SELECT m.generation, f.job_id, j.state,
                    f.available_until > clock_timestamp() AS valid
             FROM mirrors m
             LEFT JOIN mirror_files f ON f.mirror_id = m.id
                 AND m.generation = f.generation AND f.object_id = $3
             LEFT JOIN jobs j ON j.id = f.job_id
             WHERE m.project_id = $1 AND m.id = $2 AND enabled
             FOR UPDATE OF m",
            &[&project, &mirror, &obj.id],
        )
        .await?
        .ok_or_else(changed)?;
    let generation: i64 = row.get(0);

    if let Some(id) = row.get::<_, Option<Uuid>>(1) {
        let state: &str = row.get(2);

        if matches!(state, "queued" | "running" | "retrying")
            || (!force && (row.get::<_, Option<bool>>(3) == Some(true) || state != "succeeded"))
        {
            return Ok(id);
        }

        if matches!(state, "cancelled" | "failed") {
            jobs::retry(tx, config, project, id).await?;
            return Ok(id);
        }
    }

    let key = format!("{mirror}:{generation}:{}:{}", obj.id, Uuid::new_v4());

    let job = jobs::enqueue(
        tx,
        config,
        Task {
            project,
            kind: "mirror",
            key: &key,
            priority: Priority::Transfer,
            payload: json!({
                "mirror": mirror,
                "object": obj.id,
                "generation": generation,
            }),
            bytes: obj.bytes,
        },
    )
    .await?;

    tx.execute(
        "INSERT INTO mirror_files (project_id, mirror_id, object_id, generation, job_id)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (mirror_id, object_id) DO UPDATE
         SET job_id = $5, generation = $4",
        &[&project, &mirror, &obj.id, &generation, &job],
    )
    .await?;

    Ok(job)
}

pub async fn available(db: &impl GenericClient, obj: &Object) -> Result<Vec<Value>> {
    let mut urls = vec![];

    for row in db
        .query(
            "SELECT m.id, public_url, group_name, priority, required, enabled,
                    f.available_until > clock_timestamp() AS verified
             FROM mirrors m
             LEFT JOIN mirror_files f ON f.mirror_id = m.id
                 AND f.generation = m.generation AND f.object_id = $2
             WHERE m.project_id = $1
             ORDER BY priority, name",
            &[&obj.project, &obj.id],
        )
        .await?
    {
        if !row.get::<_, bool>("enabled")
            || !row.get::<_, Option<bool>>("verified").unwrap_or(false)
        {
            if row.get::<_, bool>("required") {
                return Err(ApiError::new(409, "MIRROR_NOT_READY", "必需镜像尚未就绪"));
            }
            continue;
        }

        urls.push(json!({
            "id": row.get::<_, Uuid>("id"),
            "group": row.get::<_, &str>("group_name"),
            "required": row.get::<_, bool>("required"),
            "priority": row.get::<_, i32>("priority"),
            "url": format!("{}/{}", row.get::<_, &str>("public_url"), obj.key()),
        }));
    }

    Ok(urls)
}

pub async fn maintain(db: &Pool, config: &WorkerConfig) -> Result<()> {
    let mut c = db.get().await?;

    let rows = c
        .query(
            "SELECT m.id AS mirror, o.*
             FROM mirrors m
             JOIN storage_objects o ON o.project_id = m.project_id
             LEFT JOIN mirror_files f ON f.mirror_id = m.id AND f.object_id = o.id
             LEFT JOIN jobs j ON j.id = f.job_id
             WHERE m.enabled AND o.state = 'ready'
               AND (
                   f.job_id IS NULL OR (
                       j.state = 'succeeded'
                       AND f.available_until <= clock_timestamp() + make_interval(secs => $1::int)
                   )
               )
               AND EXISTS (
                   SELECT FROM object_refs r
                   WHERE r.object_id = o.id AND r.ref_key LIKE 'mirror:%'
               )
             ORDER BY f.available_until NULLS FIRST
             LIMIT 20",
            &[&(config.mirror_recheck_hours * 360)],
        )
        .await?;

    for row in rows {
        let tx = c.transaction().await?;
        let obj = Object::read(&row);

        if schedule(&tx, config, obj.project, row.get("mirror"), &obj, true)
            .await
            .is_ok()
        {
            tx.commit().await?;
        }
    }

    Ok(())
}

async fn current(db: &impl GenericClient, lease: &Lease) -> Result<tokio_postgres::Row> {
    db.query_opt(
        "SELECT m.*, f.object_id
         FROM mirrors m
         JOIN mirror_files f ON f.mirror_id = m.id AND f.generation = m.generation
         JOIN jobs j ON f.job_id = j.id
         WHERE m.enabled AND m.project_id = $1
           AND j.id = $2 AND j.generation = $3
           AND j.state = 'running' AND j.lease_until > clock_timestamp()
           AND EXISTS (
               SELECT FROM object_refs r
               WHERE r.object_id = f.object_id AND r.ref_key LIKE 'mirror:%'
           )",
        &[&lease.project, &lease.id, &lease.generation],
    )
    .await?
    .ok_or_else(changed)
}

async fn transfer(pool: &Pool, store: &Store, lease: &Lease, cfg: &WorkerConfig) -> Result<()> {
    let row = current(&**pool.get().await?, lease).await?;
    let obj = Object::load(&**pool.get().await?, lease.project, row.get("object_id")).await?;
    let public = address(row.get("public_url"), "https")?;
    lease.progress(&**pool.get().await?, 10).await?;

    if let Some(endpoint) = row.get::<_, Option<&str>>("endpoint") {
        let url = address(endpoint, row.get("mode"))?;
        let credentials = open(
            &format!("{}:{endpoint}", row.get::<_, Uuid>("id")),
            row.get("credential"),
        )?;

        let target = transport::Remote::new(
            &url,
            row.get("host_key"),
            &credentials,
            cfg.mirror_timeout_seconds,
        )
        .await?;

        target
            .upload(&obj, store, async {
                current(&**pool.get().await?, lease).await?;
                Ok(())
            })
            .await?;

        lease.progress(&**pool.get().await?, 75).await?;
    }

    transport::verify(&public, &obj, cfg.mirror_timeout_seconds).await?;
    let mut db = pool.get().await?;
    let tx = db.transaction().await?;
    lease.check(&tx).await?;
    current(&*tx, lease).await?;

    tx.execute(
        "UPDATE mirror_files
         SET verified_at = clock_timestamp(),
             available_until = clock_timestamp() + make_interval(hours => $2)
         WHERE job_id = $1",
        &[&lease.id, &cfg.mirror_recheck_hours],
    )
    .await?;

    lease.finish(&*tx, Outcome::Done).await?;
    tx.commit().await?;

    Ok(())
}

pub async fn execute(pool: &Pool, store: &Store, lease: &Lease, cfg: &WorkerConfig) -> Result<()> {
    let status = tokio::time::timeout(
        Duration::from_secs(cfg.mirror_timeout_seconds),
        transfer(pool, store, lease, cfg),
    )
    .await;

    let code = match status {
        Ok(Ok(())) => return Ok(()),
        Err(_) => "MIRROR_TIMEOUT",
        Ok(Err(e)) => e.code(),
    };

    let mut db = pool.get().await?;
    let tx = db.transaction().await?;
    lease.check(&tx).await?;

    tx.execute(
        "UPDATE mirror_files SET available_until = NULL WHERE job_id = $1",
        &[&lease.id],
    )
    .await?;

    lease.finish(&*tx, Outcome::Retry(code)).await?;
    tx.commit().await?;

    Ok(())
}
