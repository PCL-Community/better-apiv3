use super::{
    Result, approval, conflict,
    github::Git,
    invalid, missing,
    model::{Approval, Target},
    plans, sha,
};
use crate::{
    config::Config,
    http::ApiError,
    storage::{self, Object, Reservation, Store, Upload},
};
use axum::{
    Router,
    body::Body,
    extract::{Path, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::put,
};
use base64::{
    Engine,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use deadpool_postgres::Pool;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::BTreeSet, sync::Arc};
use tokio::sync::Semaphore;
use tokio_postgres::{GenericClient, Transaction};
use uuid::Uuid;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct FileTarget {
    pub platform: String,
    pub arch: String,
    pub package_format: String,
    pub format: String,
}

impl FileTarget {
    pub fn value(&self) -> Target {
        Target {
            platform: self.platform.clone(),
            arch: self.arch.clone(),
            package_format: self.package_format.clone(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Artifact {
    pub name: String,
    pub bytes: i64,
    pub sha256: String,
    pub publish: bool,
    pub installer_for: Option<String>,
    pub repository: Option<String>,
    #[serde(default)]
    pub sparkle: bool,
    pub sparkle_signature: Option<String>,
    pub sparkle_version: Option<String>,
    pub arch: Option<String>,
    pub target: Option<FileTarget>,
}

pub fn file_name(s: &str) -> bool {
    s.len() <= 200
        && s.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._+-".contains(&b))
}

fn bad() -> ApiError {
    conflict("INVALID_METADATA", "文件与构建计划不符")
}

fn stopped() -> ApiError {
    conflict("BUILD_STOPPED", "构建已结束或已被替换")
}

fn denied() -> ApiError {
    ApiError::new(401, "BUILD_IDENTITY_INVALID", "无法验证构建身份")
}

impl Artifact {
    pub fn validate(&self, a: &Approval) -> Result<()> {
        let p = &a.snapshot.policy;
        if self.bytes <= 0
            || !storage::valid_digest(&self.sha256)
            || !file_name(&self.name)
            || self.publish && !p.github && self.installer_for.is_none()
            || !self.publish && self.target.is_none() && self.repository.is_none()
            || self.arch.is_some() != (self.repository.is_some() || self.sparkle)
            || self.sparkle_signature.is_some() != self.sparkle
            || self.sparkle_version.is_some() != self.sparkle
        {
            return Err(bad());
        }

        if let Some(ref zip) = self.installer_for
            && (!p.sparkle
                || !self.publish
                || self.repository.is_some()
                || self.target.is_some()
                || self.sparkle
                || zip
                    .strip_suffix(".zip")
                    .is_none_or(|name| format!("{name}.dmg") != self.name))
        {
            return Err(bad());
        }

        if let Some(ref kind) = self.repository {
            let ext = if kind == "apt" { ".deb" } else { ".rpm" };

            if self.target.is_some()
                || self.sparkle
                || !p.repositories.contains(kind)
                || !self.name.ends_with(ext)
                || !p
                    .targets
                    .iter()
                    .any(|t| t.platform == "linux" && Some(&t.arch) == self.arch.as_ref())
            {
                return Err(bad());
            }
        }

        if let Some(t) = &self.target
            && (!p.targets.contains(&t.value())
                || !matches!(t.format.as_str(), "zip" | "tar_gz" | "single_file")
                || (t.package_format == "portable" && t.format == "tar_gz")
                || (t.package_format == "tar-gz" && t.format != "tar_gz")
                || (t.package_format == "macos-app" && t.format == "single_file")
                || self.sparkle != (p.sparkle && t.platform == "macos"))
        {
            return Err(bad());
        }

        if self.sparkle
            && (self
                .target
                .as_ref()
                .is_none_or(|t| Some(&t.arch) != self.arch.as_ref())
                || !p.sparkle
                || self.sparkle_version != a.mac_build_number.map(|n| n.to_string())
                || self.sparkle_signature.as_ref().is_none_or(|data| {
                    STANDARD
                        .decode(data)
                        .map_or(true, |bytes| bytes.len() != 64)
                }))
        {
            return Err(bad());
        }

        Ok(())
    }

    pub fn check_format(&self, prefix: &[u8]) -> Result<()> {
        let zip = [b"PK\x03\x04", b"PK\x05\x06", b"PK\x07\x08"]
            .iter()
            .any(|head| prefix.starts_with(&head[..]));
        let gz = prefix.starts_with(b"\x1f\x8b");

        if self
            .target
            .as_ref()
            .is_some_and(|t| match t.format.as_str() {
                "zip" => !zip,
                "tar_gz" => !gz,
                "single_file" => {
                    zip || gz
                        || !["exe", "msi", "dmg", "pkg", "bin", "run", "tar"]
                            .iter()
                            .any(|s| self.name.to_lowercase().ends_with(&format!(".{s}")))
                }
                _ => true,
            })
            || match self.repository.as_deref() {
                Some("apt") => !prefix.starts_with(b"!<arch>\n"),
                Some("rpm") => !prefix.starts_with(b"\xed\xab\xee\xdb"),
                _ => false,
            }
        {
            return Err(conflict("ARTIFACT_FORMAT", "文件内容和声明的格式不符"));
        }

        Ok(())
    }
}

#[derive(Clone)]
pub struct Saved {
    pub meta: Artifact,
    pub object: Object,
    pub raw: Vec<u8>,
    pub origin: Value,
}

pub async fn load(db: &impl GenericClient, id: Uuid, attempt: i32) -> Result<Vec<Saved>> {
    let rows = db
        .query(
            "SELECT f.metadata, f.origin, o.* FROM build_files f
             JOIN storage_objects o ON f.object_id = o.id
             WHERE plan_id = $1 AND attempt = $2 AND o.state = 'ready'
             ORDER BY f.name",
            &[&id, &attempt],
        )
        .await?;

    rows.iter()
        .map(|row| {
            let raw: Vec<u8> = row.get("metadata");
            let meta: Artifact = serde_json::from_slice(&raw).map_err(|_| bad())?;
            let object = Object::read(row);
            if meta.bytes != object.bytes || meta.sha256 != object.digest {
                return Err(bad());
            }

            Ok(Saved {
                meta,
                object,
                raw,
                origin: row.get("origin"),
            })
        })
        .collect()
}

pub fn complete(a: &Approval, files: &[Saved]) -> Result<()> {
    manifest(a, files.iter().map(|f| &f.meta))
}

pub fn manifest<'a>(
    a: &Approval,
    files: impl ExactSizeIterator<Item = &'a Artifact>,
) -> Result<()> {
    let p = &a.snapshot.policy;
    let mut targets = BTreeSet::new();
    let mut packages = BTreeSet::new();
    let mut archives = BTreeSet::new();
    let mut installers = BTreeSet::new();
    let mut published = BTreeSet::new();
    let mut names = BTreeSet::new();
    let missing = || conflict("BUILD_FILES_MISSING", "实际构建文件与目标清单不一致");

    if files.len() > 128 {
        return Err(bad());
    }

    for f in files {
        f.validate(a)?;
        if !names.insert(&f.name) {
            return Err(bad());
        }
        if let Some(t) = &f.target
            && !targets.insert(t.value())
        {
            return Err(bad());
        }

        if let (Some(repo), Some(arch)) = (&f.repository, &f.arch)
            && !packages.insert((repo, arch))
        {
            return Err(bad());
        }

        if f.sparkle {
            archives.insert(&f.name);
        }

        if let Some(name) = &f.installer_for {
            installers.insert(name);
        }

        if f.publish {
            published.insert(f.name.as_str());
        }
    }

    if !installers.is_subset(&archives)
        || targets.len() != p.targets.len()
        || p.github && published.is_empty()
    {
        return Err(missing());
    }

    for t in &p.targets {
        if t.platform == "linux"
            && p.repositories
                .iter()
                .any(|repo| !packages.contains(&(repo, &t.arch)))
        {
            return Err(missing());
        }
    }

    if published
        .iter()
        .any(|n| n.ends_with(".sigstore.json") || n.starts_with("SHA256SUMS"))
        && (!published.contains("SHA256SUMS")
            || !published.contains("SHA256SUMS.launcher")
            || published.iter().any(|n| {
                if let Some(b) = n.strip_suffix(".sigstore.json") {
                    !published.contains(b)
                } else {
                    !published.contains(format!("{n}.sigstore.json").as_str())
                }
            }))
    {
        return Err(missing());
    }

    Ok(())
}

pub fn metadata(headers: &HeaderMap) -> Result<(&str, Vec<u8>, i64)> {
    let token = headers
        .get(header::AUTHORIZATION)
        .and_then(|s| s.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .filter(|v| !v.is_empty() && v.len() < 32768)
        .ok_or_else(denied)?;

    let encoded = headers
        .get("x-artifact-metadata")
        .and_then(|s| s.to_str().ok())
        .filter(|v| v.len() <= 4096)
        .ok_or_else(denied)?;
    let raw = URL_SAFE_NO_PAD.decode(encoded).map_err(|_| bad())?;

    let bytes = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok()?.parse::<i64>().ok())
        .filter(|n| *n > 0)
        .ok_or_else(|| invalid("length"))?;

    if URL_SAFE_NO_PAD.encode(&raw) != encoded {
        return Err(bad());
    }

    Ok((token, raw, bytes))
}

struct Incoming {
    pool: Pool,
    store: Store,
    git: Arc<Git>,
    slots: Semaphore,
}

pub fn routes(pool: Pool, store: Store, git: Arc<Git>, config: &Config) -> Router {
    Router::new()
        .route("/api/v3/automation/plans/{id}/files", put(upload))
        .with_state(Arc::new(Incoming {
            pool,
            store,
            git,
            slots: Semaphore::new(config.upload.max_active as usize),
        }))
}

async fn upload(
    State(s): State<Arc<Incoming>>,
    Path(plan): Path<Uuid>,
    headers: HeaderMap,
    body: Body,
) -> Response {
    let result = async {
        let _permit = s
            .slots
            .try_acquire()
            .map_err(|_| ApiError::new(429, "UPLOAD_BUSY", "上传繁忙").retry(5))?;
        receive(&s, plan, &headers, body).await
    }
    .await;

    match result {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(e) => e.render(
            &crate::http::request_id(&headers),
            &format!("/api/v3/automation/plans/{plan}/files"),
        ),
    }
}

pub async fn active(db: &impl GenericClient, id: Uuid, attempt: i32, run: i64) -> Result<()> {
    let row = db
        .query_opt(
            "SELECT
                 p.state, b.run_id,
                 EXISTS (
                     SELECT FROM build_attempts
                     WHERE plan_id = $1 AND attempt <> $2 AND run_id = $3
                 )
             FROM release_plans p
             JOIN build_attempts b ON p.id = b.plan_id AND p.attempt = b.attempt
             WHERE p.id = $1 AND p.attempt = $2",
            &[&id, &attempt, &run],
        )
        .await?
        .ok_or_else(stopped)?;
    if row.get::<_, bool>(2) {
        return Err(stopped());
    }

    if row.get::<_, &str>(0) == "dispatching" && row.get::<_, Option<i64>>(1).is_none() {
        return Err(ApiError::new(503, "RUN_RECOVERY_PENDING", "正在核实工作流运行编号").retry(5));
    }
    if row.get::<_, &str>(0) != "building" || row.get::<_, Option<i64>>(1) != Some(run) {
        return Err(stopped());
    }

    Ok(())
}

struct IncomingFile {
    id: Uuid,
    attempt: i32,
    run: i64,
    file: Artifact,
    raw: Vec<u8>,
    origin: Value,
}

impl IncomingFile {
    async fn check(&self, tx: &Transaction<'_>) -> Result<bool> {
        tx.query_one(
            "SELECT id FROM release_plans WHERE id = $1 FOR UPDATE",
            &[&self.id],
        )
        .await?;

        active(tx, self.id, self.attempt, self.run).await?;
        crate::publication::package::verify(tx, self.id, self.attempt, &self.file).await?;
        plans::authorized(tx, self.id).await?;

        let rows = tx
            .query(
                "SELECT metadata FROM build_files WHERE plan_id = $1 AND attempt = $2",
                &[&self.id, &self.attempt],
            )
            .await?;

        for row in &rows {
            let bytes: &[u8] = row.get(0);
            if bytes == self.raw {
                return Ok(true);
            }

            let old: Artifact = serde_json::from_slice(bytes).map_err(|_| bad())?;
            if old.name == self.file.name
                || (old.target.is_some()
                    && old.target.as_ref().map(FileTarget::value)
                        == self.file.target.as_ref().map(FileTarget::value))
                || (old.repository.is_some()
                    && old.repository == self.file.repository
                    && old.arch == self.file.arch)
            {
                return Err(conflict("FILE_CONFLICT", "文件或目标已存在"));
            }
        }

        if rows.len() >= 128 {
            return Err(bad());
        }

        Ok(false)
    }

    async fn commit(&self, s: &Incoming, r: &Reservation) -> Result<()> {
        let mut head = vec![];
        let mut stream = s.store.read(&r.object).await?.into_data_stream();

        while head.len() < 8 {
            let Some(chunk) = stream.next().await else {
                break;
            };

            head.extend_from_slice(
                &chunk.map_err(|_| bad())?[..]
                    .iter()
                    .take(8)
                    .copied()
                    .collect::<Vec<_>>(),
            );
        }

        drop(stream);
        self.file.check_format(&head)?;

        let mut c = s.pool.get().await?;
        let tx = c.transaction().await?;
        if self.check(&tx).await? {
            return Err(conflict("FILE_CONFLICT", "重复提交"));
        }

        r.commit(&tx).await?;
        tx.execute(
            "INSERT INTO build_files (
                 plan_id, attempt, project_id, name, object_id, metadata, origin
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7)",
            &[
                &self.id,
                &self.attempt,
                &r.object.project,
                &self.file.name,
                &r.object.id,
                &self.raw,
                &self.origin,
            ],
        )
        .await?;

        tx.commit().await?;
        Ok(())
    }
}

async fn receive(s: &Incoming, id: Uuid, headers: &HeaderMap, body: Body) -> Result<()> {
    let (token, raw, size) = metadata(headers)?;
    let file: Artifact = serde_json::from_slice(&raw).map_err(|_| bad())?;
    if size != file.bytes {
        return Err(bad());
    }

    let row = s
        .pool
        .get()
        .await?
        .query_opt(
            "SELECT approval, approval_digest, attempt FROM release_plans
             WHERE id = $1 AND state IN ('dispatching', 'building')",
            &[&id],
        )
        .await?
        .ok_or_else(missing)?;
    let a = approval(row.get(0))?;

    let audience = format!("apiv3:v1:{id}:{}:{}", row.get::<_, &str>(1), sha(&raw));
    let claims = s.git.oidc(token, &audience, &a).await?;
    file.validate(&a)?;

    let attempt: i32 = row.get(2);
    let run = claims.run()?;
    let item = IncomingFile {
        id,
        attempt,
        run,
        file,
        raw,
        origin: json!({
            "claims": claims,
            "evidence": token,
            "receivedAt": chrono::Utc::now()
        }),
    };

    {
        let mut c = s.pool.get().await?;
        let tx = c.transaction().await?;

        if item.check(&tx).await? {
            tx.commit().await?;
            drop(c);

            let obj = Object {
                id: Uuid::nil(),
                project: a.project_id,
                digest: item.file.sha256.clone(),
                bytes: size,
            };

            return storage::verify(body, &obj, None, 60).await;
        }

        tx.commit().await?;
    }

    let upload = Upload {
        project: a.project_id,
        plan: id,
        reference: format!("build:{id}:{attempt}:{}", item.file.name),
        bytes: size,
        digest: item.file.sha256.clone(),
    };
    let r = s.store.receive(&s.pool, upload, body).await?;
    let result = item.commit(s, &r).await;

    if result.is_err() {
        let _ = r.abort(&s.pool).await;
    }

    result
}
