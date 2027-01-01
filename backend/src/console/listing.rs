use crate::http::ApiError;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::{DateTime, Utc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use sha2::{Digest, Sha256};
use tokio_postgres::{
    Row,
    types::{FromSqlOwned, Json},
};
use uuid::Uuid;

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct Page<T> {
    pub items: Vec<T>,
    pub next_cursor: Option<String>,
    pub previous_cursor: Option<String>,
}

#[derive(Deserialize, Serialize)]
struct Cursor<K> {
    scope: String,
    before: bool,
    time: DateTime<Utc>,
    rank: i64,
    id: K,
}

pub(super) struct Window<K = Uuid> {
    scope: String,
    limit: usize,
    pub time: Option<DateTime<Utc>>,
    pub rank: i64,
    pub id: K,
    pub before: bool,
}

impl<K: Default + Serialize + DeserializeOwned + FromSqlOwned> Window<K> {
    pub fn new(
        cursor: Option<&str>,
        scope: impl Serialize,
        limit: usize,
    ) -> Result<Self, ApiError> {
        let invalid = || ApiError::invalid("cursor");
        let scope = URL_SAFE_NO_PAD.encode(Sha256::digest(
            serde_json::to_vec(&scope).map_err(|_| invalid())?,
        ));
        let mut page = Self {
            scope,
            limit,
            time: None,
            rank: 0,
            id: K::default(),
            before: false,
        };

        if let Some(value) = cursor {
            let data = URL_SAFE_NO_PAD.decode(value).map_err(|_| invalid())?;
            let anchor: Cursor<K> = serde_json::from_slice(&data).map_err(|_| invalid())?;
            if anchor.scope != page.scope {
                return Err(invalid());
            }

            page.time = Some(anchor.time);
            page.rank = anchor.rank;
            page.id = anchor.id;
            page.before = anchor.before;
        }
        Ok(page)
    }

    pub fn take(&self) -> i64 {
        self.limit as i64 + 1
    }

    fn encode(&self, row: &Row, before: bool) -> Result<String, ApiError> {
        let key = Cursor::<K> {
            scope: self.scope.clone(),
            before,
            time: row.try_get(0)?,
            rank: row.try_get(1)?,
            id: row.try_get(2)?,
        };
        let data = serde_json::to_vec(&key).map_err(|_| ApiError::invalid("cursor"))?;
        Ok(URL_SAFE_NO_PAD.encode(data))
    }

    pub fn collect<T: DeserializeOwned>(&self, mut rows: Vec<Row>) -> Result<Page<T>, ApiError> {
        let more = rows.len() > self.limit;
        rows.truncate(self.limit);
        if self.before {
            rows.reverse();
        }
        let anchored = self.time.is_some();
        let (previous, next) = if self.before {
            (more, anchored)
        } else {
            (anchored, more)
        };
        let previous_cursor = rows
            .first()
            .filter(|_| previous)
            .map(|r| self.encode(r, true))
            .transpose()?;
        let next_cursor = rows
            .last()
            .filter(|_| next)
            .map(|r| self.encode(r, false))
            .transpose()?;
        let items = rows
            .into_iter()
            .map(|r| r.try_get::<_, Json<T>>(3).map(|v| v.0))
            .collect::<Result<Vec<_>, _>>()?;

        Ok(Page {
            items,
            previous_cursor,
            next_cursor,
        })
    }
}
