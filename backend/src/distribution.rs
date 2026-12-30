mod download;
pub(crate) mod notes;
mod repositories;
mod sparkle;

use crate::{AppState, http::ApiError};
use axum::{
    Router,
    body::Body,
    http::{HeaderValue, Response, response::Builder},
    routing::get,
};
use base64::{Engine, engine::general_purpose::STANDARD};

const IMMUTABLE: &str = "public, max-age=31536000, immutable";
const XML: &str = "application/xml; charset=utf-8";
const BINARY: &str = "application/octet-stream";
const TEXT: &str = "text/plain; charset=utf-8";

type Reply = Result<Response<Body>, ApiError>;

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/v3/{org}/{project}/objects/{digest}/{name}",
            get(download::direct),
        )
        .route(
            "/v3/{org}/{project}/sparkle/{channel}/appcast.xml",
            get(sparkle::feed),
        )
        .route(
            "/v3/{org}/{project}/sparkle/publications/{file}",
            get(sparkle::object),
        )
        .route(
            "/v3/{org}/{project}/sparkle/notes/{release}/{file}",
            get(notes::page),
        )
        .route("/v3/{org}/{project}/deb/{*path}", get(repositories::apt))
        .route("/v3/{org}/{project}/rpm/{*path}", get(repositories::rpm))
}

fn invalid() -> ApiError {
    ApiError::new(400, "VALIDATION_ERROR", "请求参数不合法")
}

fn project_missing() -> ApiError {
    ApiError::new(404, "PROJECT_NOT_FOUND", "项目不存在")
}

fn hex_digest(value: &str, length: usize) -> bool {
    value.len() == length
        && value
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}

fn valid_component(value: &str) -> bool {
    (1..=32).contains(&value.len())
        && !value.starts_with('-')
        && value
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
}

fn representation(content_type: &str, digest: &[u8], etag: &str, cache: &str) -> Builder {
    Response::builder()
        .header("content-type", content_type)
        .header(
            "content-digest",
            format!("sha-256=:{}:", STANDARD.encode(digest)),
        )
        .header("etag", format!("\"{etag}\""))
        .header("cache-control", cache)
        .header(
            "x-content-type-options",
            HeaderValue::from_static("nosniff"),
        )
}

fn respond(builder: Builder, bytes: impl Into<Body>) -> Reply {
    builder
        .body(bytes.into())
        .map_err(|_| ApiError::new(500, "INTERNAL_ERROR", "生成响应失败"))
}
