use crate::{AppState, http::ApiError, limits::busy};
use axum::{
    Router,
    body::{Body, Bytes},
    extract::{Path, State},
    http::header,
    response::Response,
    routing::get,
};
use base64::{Engine, engine::general_purpose::STANDARD};
use chrono::{DateTime, Utc};
use deadpool_postgres::Pool;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    sync::{Semaphore, watch},
    time::timeout,
};
use uuid::Uuid;

const HEAD: &str = "
    SELECT h.envelope, h.delegation_digest, o.id, p.id, c.id, h.epoch, h.sequence, h.policy_version,
           h.action, h.release_id, h.index_digest, octet_length(i.body)
    FROM organizations o
    JOIN projects p ON p.organization_id = o.id
    JOIN channels c ON c.project_id = p.id
    JOIN channel_heads h ON h.channel_id = c.id
    JOIN release_indexes i ON i.project_id = p.id AND i.digest = h.index_digest
    WHERE o.slug = $1 AND p.slug = $2 AND p.visibility = 'public' AND c.slug = $3
      AND i.published_at <= statement_timestamp()";

const INDEX: &str = "
    SELECT i.body FROM organizations o
    JOIN projects p ON p.organization_id = o.id
    JOIN release_indexes i ON i.project_id = p.id
    WHERE o.slug = $1 AND p.slug = $2 AND p.visibility = 'public' AND i.digest = $3
      AND i.published_at <= statement_timestamp()";

const DELEGATION: &str = "
    SELECT d.bundle FROM organizations o
    JOIN projects p ON p.organization_id = o.id
    JOIN delegations d ON d.project_id = p.id
    WHERE o.slug = $1 AND p.slug = $2 AND p.visibility = 'public' AND d.digest = $3";

#[derive(Clone, Copy, Hash, Eq, PartialEq)]
enum Resource {
    Head,
    Index,
    Delegation,
}

#[derive(Clone, Hash, Eq, PartialEq)]
struct Key {
    resource: Resource,
    org: String,
    project: String,
    value: String,
}

struct Document {
    data: Bytes,
    etag: String,
    delegation: Option<String>,
    validity: Option<(DateTime<Utc>, DateTime<Utc>)>,
}

#[derive(Deserialize)]
struct Envelope<'a> {
    payload: &'a str,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Head {
    org_id: Uuid,
    project_id: Uuid,
    channel_id: Uuid,
    project: String,
    channel: String,
    epoch: i64,
    sequence: i64,
    policy_version: i64,
    operation: String,
    release_id: Uuid,
    index: Index,
    issued_at: DateTime<Utc>,
    expires_at: DateTime<Utc>,
}

#[derive(Deserialize)]
struct Index {
    sha256: String,
    bytes: i32,
}

fn missing() -> ApiError {
    ApiError::new(404, "AUTOMATION_NOT_FOUND", "未找到频道或发布任务")
}

fn invalid() -> ApiError {
    ApiError::new(503, "HEAD_INVALID", "更新信息暂时不可用")
}

impl Document {
    fn head(key: &Key, row: &tokio_postgres::Row, data: Bytes) -> Result<Self, ApiError> {
        let envelope: Envelope = serde_json::from_slice(&data).map_err(|_| invalid())?;
        let raw = STANDARD.decode(envelope.payload).map_err(|_| invalid())?;
        let head: Head = serde_json::from_slice(&raw).map_err(|_| invalid())?;

        if head.org_id != row.try_get::<_, Uuid>(2)?
            || head.project_id != row.try_get::<_, Uuid>(3)?
            || head.channel_id != row.try_get::<_, Uuid>(4)?
            || head.project != key.project
            || head.channel != key.value
            || head.epoch != row.try_get::<_, i64>(5)?
            || head.sequence != row.try_get::<_, i64>(6)?
            || head.policy_version != row.try_get::<_, i64>(7)?
            || head.operation != row.try_get::<_, &str>(8)?
            || head.release_id != row.try_get::<_, Uuid>(9)?
            || head.index.sha256 != row.try_get::<_, &str>(10)?
            || head.index.bytes != row.try_get::<_, i32>(11)?
            || head.issued_at >= head.expires_at
        {
            return Err(invalid());
        }

        let delegation: Option<String> = row.try_get(1)?;
        let hash = Sha256::new()
            .chain_update(&data)
            .chain_update(delegation.as_deref().unwrap_or_default())
            .finalize();

        Ok(Self {
            data,
            etag: format!("\"{}\"", hex::encode(hash)),
            delegation,
            validity: Some((head.issued_at, head.expires_at)),
        })
    }

    fn response(&self, now: DateTime<Utc>) -> Result<Response, ApiError> {
        let mut builder = Response::builder()
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::ETAG, &self.etag);

        if let Some((issued, expires)) = self.validity {
            if now >= expires {
                return Err(ApiError::new(
                    503,
                    "HEAD_EXPIRED",
                    "更新信息已过期，请稍后重试",
                ));
            }

            if now < issued {
                return Err(invalid());
            }

            let age = (expires - now).num_seconds().min(30);
            builder = builder.header(
                header::CACHE_CONTROL,
                format!("public, max-age={age}, must-revalidate"),
            );

            if let Some(digest) = &self.delegation {
                builder = builder.header("x-apiv3-delegation", digest);
            }
        } else {
            builder = builder.header(header::CACHE_CONTROL, "public, max-age=31536000, immutable");
        }

        builder
            .body(Body::from(self.data.clone()))
            .map_err(|_| invalid())
    }
}

type Loaded = Result<Arc<Document>, ApiError>;

pub struct Reads {
    active: Mutex<HashMap<Key, watch::Receiver<Option<Loaded>>>>,
    budget: Semaphore,
    queue: Semaphore,
}

impl Reads {
    pub fn new(limit: usize) -> Self {
        Self {
            active: Mutex::default(),
            budget: Semaphore::new(limit),
            queue: Semaphore::new(limit * 3),
        }
    }

    async fn query(&self, db: Pool, key: &Key) -> Loaded {
        let _queued = self.queue.try_acquire().map_err(|_| busy())?;
        let _permit = timeout(Duration::from_millis(150), self.budget.acquire())
            .await
            .map_err(|_| busy())?
            .map_err(|_| busy())?;
        let timer = crate::metrics::WAIT
            .with_label_values(&["update_pool"])
            .start_timer();
        let conn = db.get().await?;
        timer.observe_duration();

        let query = conn
            .prepare_cached(match key.resource {
                Resource::Head => HEAD,
                Resource::Index => INDEX,
                Resource::Delegation => DELEGATION,
            })
            .await?;

        let row = conn
            .query_opt(&query, &[&key.org, &key.project, &key.value])
            .await?
            .ok_or_else(missing)?;
        drop(conn);
        let data = Bytes::from(row.try_get::<_, Vec<u8>>(0)?);

        if key.resource == Resource::Head {
            return Document::head(key, &row, data).map(Arc::new);
        }

        if hex::encode(Sha256::digest(&data)) != key.value {
            return Err(missing());
        }

        Ok(Arc::new(Document {
            data,
            etag: format!("\"{}\"", key.value),
            validity: None,
            delegation: None,
        }))
    }

    async fn resolve(self: &Arc<Self>, db: Pool, key: Key) -> Loaded {
        let mut receiver = {
            let mut active = self.active.lock().unwrap();

            if let Some(existing) = active.get(&key) {
                existing.clone()
            } else {
                let (tx, rx) = watch::channel(None);
                let reads = self.clone();
                active.insert(key.clone(), rx.clone());

                tokio::spawn(async move {
                    let result = reads.query(db, &key).await;
                    reads.active.lock().unwrap().remove(&key);
                    tx.send_replace(Some(result));
                });

                rx
            }
        };

        receiver.changed().await.map_err(|_| busy())?;

        receiver.borrow_and_update().clone().ok_or_else(busy)?
    }
}

type Params = Path<(String, String, String)>;

async fn read(
    state: AppState,
    Path((org, project, value)): Params,
    resource: Resource,
) -> Result<Response, ApiError> {
    for (name, slug) in [("org", &org), ("project", &project)] {
        if slug.encode_utf16().count() > 63 {
            return Err(ApiError::invalid(name));
        }
    }

    let value = match resource {
        Resource::Head if value.encode_utf16().count() > 63 => {
            return Err(ApiError::invalid("channel"));
        }
        Resource::Head => value,
        _ => value
            .strip_suffix(".json")
            .filter(|s| {
                s.len() == 64
                    && s.bytes()
                        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            })
            .ok_or_else(|| ApiError::invalid("file"))?
            .to_string(),
    };

    let key = Key {
        resource,
        org,
        project,
        value,
    };

    state
        .reads
        .resolve(state.db, key)
        .await?
        .response(Utc::now())
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/v3/{org}/{project}/channels/{channel}/head",
            get(|State(s), p| read(s, p, Resource::Head)),
        )
        .route(
            "/v3/{org}/{project}/indexes/{file}",
            get(|State(s), p| read(s, p, Resource::Index)),
        )
        .route(
            "/v3/{org}/{project}/delegations/{file}",
            get(|State(s), p| read(s, p, Resource::Delegation)),
        )
}
