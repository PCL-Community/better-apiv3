use crate::{
    config::{Config, UploadConfig},
    http::ApiError,
};
use axum::body::Body;
use deadpool_postgres::Pool;
use futures_util::StreamExt;
use reqwest::{Client, StatusCode};
use rusty_s3::{Bucket, Credentials, S3Action, UrlStyle};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{env, io::ErrorKind, path::PathBuf, sync::Arc, time::Duration};
use tokio::{
    fs::{self, File},
    io::{AsyncSeekExt, AsyncWriteExt},
    time::timeout,
};
use tokio_postgres::{GenericClient, Row, Transaction};
use tokio_util::io::ReaderStream;
use uuid::Uuid;

type Result<T> = std::result::Result<T, ApiError>;
const SIGN_VALID: Duration = Duration::from_secs(600);

fn offline() -> ApiError {
    ApiError::new(503, "STORAGE_UNAVAILABLE", "无法访问对象存储")
}

fn mismatch() -> ApiError {
    ApiError::new(422, "FILE_MISMATCH", "文件长度或摘要不符")
}

fn conflict() -> ApiError {
    ApiError::new(409, "UPLOAD_CONFLICT", "文件信息已变更或上传已过期")
}

fn busy() -> ApiError {
    ApiError::new(429, "UPLOAD_BUSY", "上传暂存空间或并发数已达上限").retry(5)
}

fn expired() -> ApiError {
    ApiError::new(408, "UPLOAD_TIMEOUT", "上传超时")
}

pub fn valid_digest(digest: &str) -> bool {
    digest.len() == 64
        && digest
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Object {
    pub id: Uuid,
    pub project: Uuid,
    pub digest: String,
    pub bytes: i64,
}

impl Object {
    pub fn key(&self) -> String {
        format!("objects/{}/{}/{}", self.project, self.id, self.digest)
    }

    pub fn read(row: &Row) -> Self {
        Self {
            id: row.get("id"),
            project: row.get("project_id"),
            digest: row.get("digest"),
            bytes: row.get("bytes"),
        }
    }

    pub async fn load(db: &impl GenericClient, project: Uuid, id: Uuid) -> Result<Self> {
        db.query_opt(
            "SELECT * FROM storage_objects WHERE project_id = $1 AND id = $2 AND state = 'ready'",
            &[&project, &id],
        )
        .await?
        .as_ref()
        .map(Self::read)
        .ok_or_else(offline)
    }

    pub async fn attach(&self, tx: &Transaction<'_>, reference: &str) -> Result<()> {
        let row = tx
            .query_one(
                "INSERT INTO object_refs (project_id, ref_key, object_id)
                 VALUES ($1, $2, $3)
                 ON CONFLICT (project_id, ref_key) DO UPDATE
                 SET ref_key = excluded.ref_key
                 RETURNING object_id",
                &[&self.project, &reference, &self.id],
            )
            .await?;

        if row.get::<_, Uuid>(0) != self.id {
            return Err(conflict());
        }

        Ok(())
    }
}

pub struct Upload {
    pub project: Uuid,
    pub plan: Uuid,
    pub reference: String,
    pub digest: String,
    pub bytes: i64,
}

pub struct Reservation {
    pub object: Object,
    pub reference: String,
    token: Uuid,
    fresh: bool,
    verified: bool,
}

impl Reservation {
    pub async fn commit(&self, tx: &Transaction<'_>) -> Result<()> {
        if !self.verified {
            return Err(conflict());
        }

        let n = tx
            .execute(
                "DELETE FROM storage_reservations
                 WHERE id = $1 AND expires_at > clock_timestamp()",
                &[&self.token],
            )
            .await?;

        if n != 1 {
            return Err(conflict());
        }

        let n = tx
            .execute(
                "UPDATE storage_objects
                 SET state = 'ready', touched_at = clock_timestamp()
                 WHERE id = $1 AND state <> 'deleting'",
                &[&self.object.id],
            )
            .await?;

        if n != 1 {
            return Err(conflict());
        }

        self.object.attach(tx, &self.reference).await
    }

    pub async fn abort(&self, pool: &Pool) -> Result<()> {
        pool.get()
            .await?
            .execute(
                "DELETE FROM storage_reservations WHERE id = $1",
                &[&self.token],
            )
            .await?;

        Ok(())
    }
}

struct Remote {
    bucket: Bucket,
    credentials: Credentials,
    client: Client,
    base: String,
}

enum Location {
    Local(PathBuf),
    S3(Box<Remote>),
}

#[derive(Clone)]
pub struct Store {
    location: Arc<Location>,
    limits: UploadConfig,
}

impl Store {
    pub fn new(config: &Config) -> anyhow::Result<Option<Self>> {
        config.validate()?;

        let location = if let Some(ref root) = config.object_root {
            Location::Local(root.to_owned())
        } else if let Some(s3) = &config.s3 {
            Location::S3(Box::new(Remote {
                bucket: Bucket::new(
                    s3.endpoint.parse()?,
                    UrlStyle::Path,
                    s3.bucket.clone(),
                    s3.region.clone(),
                )?,
                credentials: Credentials::new(
                    env::var("APIV3_S3_ACCESS_KEY_ID")?,
                    env::var("APIV3_S3_SECRET_ACCESS_KEY")?,
                ),
                client: Client::builder()
                    .no_proxy()
                    .redirect(reqwest::redirect::Policy::none())
                    .connect_timeout(Duration::from_secs(5))
                    .read_timeout(Duration::from_secs(config.upload.idle_seconds))
                    .timeout(Duration::from_secs(config.upload.deadline_seconds))
                    .build()?,
                base: s3.public_base_url.trim_end_matches('/').into(),
            }))
        } else {
            return Ok(None);
        };

        Ok(Some(Self {
            location: Arc::new(location),
            limits: config.upload.clone(),
        }))
    }

    pub fn public_url(&self, object: &Object) -> Option<String> {
        match self.location.as_ref() {
            Location::S3(s) => Some(format!("{}/{}", s.base, object.key())),
            Location::Local(_) => None,
        }
    }

    pub async fn init(&self) -> Result<()> {
        match self.location.as_ref() {
            Location::Local(root) => fs::create_dir_all(root).await.map_err(|_| offline())?,
            Location::S3(s) => {
                let response = s
                    .client
                    .head(s.bucket.head_bucket(Some(&s.credentials)).sign(SIGN_VALID))
                    .send()
                    .await
                    .map_err(|_| offline())?;

                if response.status() == StatusCode::NOT_FOUND {
                    let create = s.bucket.create_bucket(&s.credentials);

                    if !s
                        .client
                        .put(create.sign(SIGN_VALID))
                        .body(create.body())
                        .send()
                        .await
                        .map_err(|_| offline())?
                        .status()
                        .is_success()
                    {
                        return Err(offline());
                    }
                }
            }
        }

        self.probe().await
    }

    pub async fn probe(&self) -> Result<()> {
        match self.location.as_ref() {
            Location::Local(root) => {
                let _ = fs::read_dir(root).await.map_err(|_| offline())?;
            }
            Location::S3(s) => {
                if !s
                    .client
                    .head(s.bucket.head_bucket(Some(&s.credentials)).sign(SIGN_VALID))
                    .send()
                    .await
                    .map_err(|_| offline())?
                    .status()
                    .is_success()
                {
                    return Err(offline());
                }
            }
        }

        Ok(())
    }

    pub async fn reserve(&self, pool: &Pool, file: Upload) -> Result<Reservation> {
        let Upload {
            project,
            plan,
            reference,
            digest,
            bytes,
        } = file;
        let limits = &self.limits;

        if !valid_digest(&digest) || bytes <= 0 || reference.is_empty() || reference.len() > 512 {
            return Err(ApiError::invalid("file"));
        }

        if bytes > limits.max_file_bytes {
            return Err(ApiError::new(413, "FILE_TOO_LARGE", "文件过大"));
        }

        let free = free_space()?;
        let mut c = pool.get().await?;
        let tx = c.transaction().await?;
        tx.execute("SELECT pg_advisory_xact_lock(73578872450467)", &[])
            .await?;

        tx.execute(
            "DELETE FROM storage_reservations WHERE expires_at <= clock_timestamp()",
            &[],
        )
        .await?;

        let usage = tx
            .query_one(
                "SELECT count(*),
                        count(*) FILTER (WHERE project_id = $1),
                        count(*) FILTER (WHERE plan_id = $2),
                        coalesce(sum(bytes), 0)::bigint,
                        bool_or(project_id = $1 AND (ref_key = $3 OR digest = $4))
                 FROM storage_reservations",
                &[&project, &plan, &reference, &digest],
            )
            .await?;
        let needed = usage.get::<_, i64>(3).saturating_add(bytes);

        if usage.get::<_, i64>(0) >= limits.max_active
            || usage.get::<_, i64>(1) >= limits.per_project
            || usage.get::<_, i64>(2) >= limits.per_plan
            || needed > limits.max_temporary_bytes
            || free.saturating_sub(limits.reserve_disk_bytes) < needed as u64
            || usage.get::<_, Option<bool>>(4).unwrap_or(false)
        {
            return Err(busy());
        }

        if tx
            .query_opt(
                "SELECT FROM object_refs r
                 JOIN storage_objects o ON o.id = r.object_id
                 WHERE r.project_id = $1 AND r.ref_key = $2 AND o.digest <> $3",
                &[&project, &reference, &digest],
            )
            .await?
            .is_some()
        {
            return Err(conflict());
        }

        let (object, fresh) = if let Some(row) = tx
            .query_opt(
                "SELECT * FROM storage_objects WHERE project_id = $1 AND digest = $2 FOR UPDATE",
                &[&project, &digest],
            )
            .await?
        {
            let obj = Object::read(&row);

            if obj.bytes != bytes {
                return Err(mismatch());
            }

            match row.get::<_, &str>("state") {
                "deleting" => return Err(busy()),
                "ready" => (obj, false),
                _ => (obj, true),
            }
        } else {
            let usage: i64 = tx
                .query_one(
                    "SELECT coalesce(sum(bytes), 0)::bigint
                     FROM storage_objects
                     WHERE project_id = $1",
                    &[&project],
                )
                .await?
                .get(0);

            if usage.saturating_add(bytes) > limits.max_project_bytes {
                return Err(ApiError::new(413, "STORAGE_QUOTA", "项目存储空间不足"));
            }

            let row = tx
                .query_one(
                    "INSERT INTO storage_objects (project_id, digest, bytes, state)
                     VALUES ($1, $2, $3, 'reserved')
                     RETURNING *",
                    &[&project, &digest, &bytes],
                )
                .await?;

            (Object::read(&row), true)
        };

        let token = Uuid::new_v4();
        let lifetime = limits.deadline_seconds as i32 + 120;

        tx.execute(
            "INSERT INTO storage_reservations (
                 id, project_id, plan_id, ref_key, digest, bytes, expires_at
             )
             VALUES ($1, $2, $3, $4, $5, $6, clock_timestamp() + make_interval(secs => $7::int))",
            &[
                &token, &project, &plan, &reference, &digest, &bytes, &lifetime,
            ],
        )
        .await?;

        tx.commit().await?;

        Ok(Reservation {
            object,
            reference,
            token,
            fresh,
            verified: false,
        })
    }

    pub async fn receive(&self, pool: &Pool, file: Upload, body: Body) -> Result<Reservation> {
        let mut reservation = self.reserve(pool, file).await?;
        let result = timeout(
            Duration::from_secs(self.limits.deadline_seconds),
            self.write(pool, &reservation, body),
        )
        .await
        .unwrap_or_else(|_| Err(expired()));

        if let Err(e) = result {
            let _ = reservation.abort(pool).await;
            return Err(e);
        }

        reservation.verified = true;

        Ok(reservation)
    }

    async fn write(&self, pool: &Pool, reservation: &Reservation, body: Body) -> Result<()> {
        let object = &reservation.object;
        let mut scratch = File::from_std(tempfile::tempfile().map_err(|_| offline())?);
        verify(body, object, Some(&mut scratch), self.limits.idle_seconds).await?;

        if reservation.fresh {
            scratch.rewind().await.map_err(|_| offline())?;

            let n = pool
                .get()
                .await?
                .execute(
                    "UPDATE storage_objects
                     SET state = 'staging', touched_at = clock_timestamp()
                     WHERE id = $1 AND state IN ('reserved', 'staging')
                       AND EXISTS (
                           SELECT FROM storage_reservations
                           WHERE id = $2 AND expires_at > clock_timestamp()
                           FOR UPDATE
                       )",
                    &[&object.id, &reservation.token],
                )
                .await?;

            if n != 1 {
                return Err(conflict());
            }

            self.put(object, scratch, false).await?;
        }

        self.verify(object).await
    }

    pub(crate) async fn restore(&self, object: &Object, file: File) -> Result<()> {
        self.put(object, file, true).await?;
        self.verify(object).await
    }

    async fn put(&self, object: &Object, mut file: File, create_only: bool) -> Result<()> {
        let key = object.key();

        match self.location.as_ref() {
            Location::Local(root) => {
                let path = root.join(key);
                let folder = path.parent().ok_or_else(offline)?;
                fs::create_dir_all(folder).await.map_err(|_| offline())?;
                let temp = tempfile::NamedTempFile::new_in(folder).map_err(|_| offline())?;
                let mut out = File::from_std(temp.reopen().map_err(|_| offline())?);
                tokio::io::copy(&mut file, &mut out)
                    .await
                    .map_err(|_| offline())?;

                out.sync_all().await.map_err(|_| offline())?;

                if create_only {
                    match temp.persist_noclobber(&path) {
                        Ok(_) => (),
                        Err(e) if e.error.kind() == ErrorKind::AlreadyExists => return Ok(()),
                        Err(_) => return Err(offline()),
                    }
                } else {
                    temp.persist(&path).map_err(|_| offline())?;
                }

                File::open(folder)
                    .await
                    .map_err(|_| offline())?
                    .sync_all()
                    .await
                    .map_err(|_| offline())?;
            }
            Location::S3(s) => {
                let url = s
                    .bucket
                    .put_object(Some(&s.credentials), &key)
                    .sign(SIGN_VALID);
                let mut request = s.client.put(url).header("Content-Length", object.bytes);

                if create_only {
                    request = request.header("If-None-Match", "*");
                }

                let status = request
                    .body(reqwest::Body::wrap_stream(ReaderStream::new(file)))
                    .send()
                    .await
                    .map_err(|_| offline())?
                    .status();

                if !(status.is_success()
                    || create_only && status == StatusCode::PRECONDITION_FAILED)
                {
                    return Err(offline());
                }
            }
        }

        Ok(())
    }

    pub async fn read(&self, object: &Object) -> Result<Body> {
        let key = object.key();

        match self.location.as_ref() {
            Location::Local(root) => Ok(Body::from_stream(ReaderStream::new(
                File::open(root.join(key)).await.map_err(|_| offline())?,
            ))),
            Location::S3(s) => {
                let resp = s
                    .client
                    .get(
                        s.bucket
                            .get_object(Some(&s.credentials), &key)
                            .sign(SIGN_VALID),
                    )
                    .send()
                    .await
                    .map_err(|_| offline())?;

                if resp.status() != StatusCode::OK {
                    return Err(offline());
                }

                Ok(Body::from_stream(resp.bytes_stream()))
            }
        }
    }

    pub async fn range(&self, object: &Object, first: i64, last: i64) -> Result<Body> {
        use tokio::io::AsyncReadExt;

        if first < 0 || last < first || last >= object.bytes {
            return Err(mismatch());
        }

        let key = object.key();
        let length = (last - first + 1) as u64;

        match self.location.as_ref() {
            Location::Local(root) => {
                let mut f = File::open(root.join(key)).await.map_err(|_| offline())?;

                if f.metadata().await.map_err(|_| offline())?.len() != object.bytes as u64 {
                    return Err(offline());
                }

                f.seek(std::io::SeekFrom::Start(first as u64))
                    .await
                    .map_err(|_| offline())?;

                Ok(Body::from_stream(ReaderStream::new(f.take(length))))
            }
            Location::S3(s) => {
                let response = s
                    .client
                    .get(
                        s.bucket
                            .get_object(Some(&s.credentials), &key)
                            .sign(SIGN_VALID),
                    )
                    .header("range", format!("bytes={first}-{last}"))
                    .send()
                    .await
                    .map_err(|_| offline())?;

                if response.status() != StatusCode::PARTIAL_CONTENT
                    || response.content_length() != Some(length)
                    || response
                        .headers()
                        .get("content-range")
                        .is_none_or(|h| h != &format!("bytes {first}-{last}/{}", object.bytes))
                {
                    return Err(offline());
                }

                Ok(Body::from_stream(response.bytes_stream()))
            }
        }
    }

    pub async fn verify(&self, obj: &Object) -> Result<()> {
        verify(self.read(obj).await?, obj, None, self.limits.idle_seconds).await
    }

    pub async fn download(&self, obj: &Object, file: &mut File) -> Result<()> {
        verify(
            self.read(obj).await?,
            obj,
            Some(file),
            self.limits.idle_seconds,
        )
        .await
    }

    async fn delete(&self, obj: &Object) -> Result<()> {
        let key = obj.key();

        match self.location.as_ref() {
            Location::Local(root) => {
                let path = root.join(key);

                if let Err(e) = fs::remove_file(&path).await
                    && e.kind() != ErrorKind::NotFound
                {
                    return Err(offline());
                }

                if let Some(parent) = path.parent() {
                    let _ = fs::remove_dir(parent).await;
                }
            }
            Location::S3(s) => {
                let status = s
                    .client
                    .delete(
                        s.bucket
                            .delete_object(Some(&s.credentials), &key)
                            .sign(SIGN_VALID),
                    )
                    .send()
                    .await
                    .map_err(|_| offline())?
                    .status();

                if !status.is_success() && status != StatusCode::NOT_FOUND {
                    return Err(offline());
                }

                let status = s
                    .client
                    .head(
                        s.bucket
                            .head_object(Some(&s.credentials), &key)
                            .sign(SIGN_VALID),
                    )
                    .send()
                    .await
                    .map_err(|_| offline())?
                    .status();

                if status != StatusCode::NOT_FOUND {
                    return Err(offline());
                }
            }
        }

        Ok(())
    }

    pub async fn candidates(&self, pool: &Pool) -> Result<Vec<Object>> {
        Ok(pool
            .get()
            .await?
            .query(
                "SELECT * FROM unreferenced_objects
                 WHERE state = 'deleting'
                    OR touched_at < clock_timestamp() - make_interval(hours => $1)
                 ORDER BY touched_at, id
                 LIMIT 100",
                &[&self.limits.gc_grace_hours],
            )
            .await?
            .iter()
            .map(Object::read)
            .collect())
    }

    pub async fn collect(&self, pool: &Pool, id: Uuid) -> Result<bool> {
        let object = {
            let mut c = pool.get().await?;
            let tx = c.transaction().await?;

            let Some(row) = tx
                .query_opt(
                    "SELECT * FROM storage_objects
                     WHERE id = $1 AND (
                         state = 'deleting'
                         OR touched_at < clock_timestamp() - make_interval(hours => $2)
                     )
                     FOR UPDATE",
                    &[&id, &self.limits.gc_grace_hours],
                )
                .await?
            else {
                return Ok(false);
            };

            let n = tx
                .execute(
                    "UPDATE storage_objects
                     SET state = 'deleting', touched_at = clock_timestamp()
                     WHERE id = $1 AND EXISTS (SELECT FROM unreferenced_objects WHERE id = $1)",
                    &[&id],
                )
                .await?;

            if n == 0 {
                return Ok(false);
            }

            tx.commit().await?;

            Object::read(&row)
        };

        self.delete(&object).await?;

        Ok(pool
            .get()
            .await?
            .execute(
                "DELETE FROM storage_objects WHERE id = $1 AND state = 'deleting'",
                &[&id],
            )
            .await?
            == 1)
    }

    pub async fn reconcile(&self, pool: &Pool) -> Result<Vec<Uuid>> {
        let mut cursor = Uuid::nil();
        let mut bad = vec![];

        loop {
            let rows = pool
                .get()
                .await?
                .query(
                    "SELECT *
                     FROM storage_objects
                     WHERE state = 'ready' AND id > $1
                     ORDER BY id
                     LIMIT 100",
                    &[&cursor],
                )
                .await?;

            if rows.is_empty() {
                break;
            }

            for row in rows {
                let object = Object::read(&row);
                cursor = object.id;
                if self.verify(&object).await.is_err() {
                    bad.push(cursor)
                }
            }
        }

        Ok(bad)
    }
}

#[cfg(unix)]
fn free_space() -> Result<u64> {
    let stat = rustix::fs::statvfs(env::temp_dir()).map_err(|_| offline())?;
    Ok(stat.f_bavail.saturating_mul(stat.f_frsize))
}

#[cfg(not(unix))]
fn free_space() -> Result<u64> {
    Err(offline())
}

pub async fn verify(
    body: Body,
    obj: &Object,
    mut file: Option<&mut File>,
    idle: u64,
) -> Result<()> {
    let mut stream = body.into_data_stream();
    let mut hash = Sha256::new();
    let mut remaining = obj.bytes;

    while let Some(next) = timeout(Duration::from_secs(idle), stream.next())
        .await
        .map_err(|_| expired())?
    {
        let chunk = next.map_err(|_| ApiError::new(400, "UPLOAD_INTERRUPTED", "文件传输中断"))?;
        remaining -= chunk.len() as i64;

        if remaining < 0 {
            return Err(mismatch());
        }

        hash.update(&chunk);

        if let Some(out) = file.as_mut() {
            out.write_all(&chunk).await.map_err(|_| offline())?
        }
    }

    if remaining != 0 || hex::encode(hash.finalize()) != obj.digest {
        return Err(mismatch());
    }

    if let Some(out) = file {
        out.flush().await.map_err(|_| offline())?
    }

    Ok(())
}
