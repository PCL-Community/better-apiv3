use super::{ApiError, AppState, BINARY, IMMUTABLE, Reply};
use crate::storage::{Object, Store, valid_digest};
use axum::{
    body::Body,
    extract::{Path, State},
    http::{HeaderMap, Response, header},
};

pub(super) async fn direct(
    State(s): State<AppState>,
    Path((org, project, digest, name)): Path<(String, String, String, String)>,
    headers: HeaderMap,
) -> Reply {
    let missing = || ApiError::new(404, "FILE_NOT_FOUND", "文件不存在");

    if !valid_digest(&digest) || name.len() > 200 {
        return Err(missing());
    }

    let row =
        s.db.get()
            .await?
            .query_opt(
                "SELECT b.*
                 FROM organizations o
                 JOIN projects p ON p.organization_id = o.id
                 JOIN storage_objects b ON b.project_id = p.id
                 JOIN published_objects f ON b.id = f.object_id AND b.project_id = f.project_id
                 JOIN release_descriptions d ON f.release_id = d.id
                 WHERE o.slug = $1 AND p.slug = $2 AND p.visibility = 'public'
                   AND b.digest = $3 AND b.state = 'ready' AND f.name = $4
                   AND d.published_at <= statement_timestamp()
                 LIMIT 1",
                &[&org, &project, &digest, &name],
            )
            .await?
            .ok_or_else(missing)?;
    let store = s.store.as_ref().ok_or_else(missing)?;

    serve(store, &Object::read(&row), &headers, BINARY, IMMUTABLE).await
}

fn span(value: &str, length: i64) -> Option<(i64, i64)> {
    let (start, end) = value.strip_prefix("bytes=")?.split_once('-')?;
    let decimal = |s: &str| {
        s.bytes()
            .all(|b| b.is_ascii_digit())
            .then(|| s.parse::<i64>().ok())
            .flatten()
    };

    if start.is_empty() {
        let count = decimal(end)?;
        return (count > 0).then_some(((length - count).max(0), length - 1));
    }

    let first = decimal(start)?;
    let last = if end.is_empty() {
        length - 1
    } else {
        decimal(end)?.min(length - 1)
    };

    (first <= last).then_some((first, last))
}

pub(super) async fn serve(
    store: &Store,
    obj: &Object,
    headers: &HeaderMap,
    mime: &str,
    cache: &str,
) -> Reply {
    let etag = format!("\"{}\"", obj.digest);
    let size = obj.bytes;

    if let Some(value) = headers.get(header::RANGE)
        && headers.get(header::IF_RANGE).is_none_or(|h| h == &etag)
    {
        let Some((start, end)) = value.to_str().ok().and_then(|s| span(s, size)) else {
            return super::respond(
                Response::builder()
                    .status(416)
                    .header("content-range", format!("bytes */{size}")),
                Body::empty(),
            );
        };

        let b = Response::builder()
            .status(206)
            .header("accept-ranges", "bytes")
            .header("etag", etag)
            .header("content-type", mime)
            .header("content-range", format!("bytes {start}-{end}/{size}"))
            .header("content-length", end - start + 1)
            .header("cache-control", cache);

        return super::respond(b, store.range(obj, start, end).await?);
    }

    let digest = hex::decode(&obj.digest).map_err(|_| super::invalid())?;
    let b = super::representation(mime, &digest, &obj.digest, cache)
        .header("accept-ranges", "bytes")
        .header("content-length", size);

    super::respond(b, store.read(obj).await?)
}
