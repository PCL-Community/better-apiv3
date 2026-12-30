use crate::{AppState, limits::busy};
use axum::{
    Json,
    body::{Body, to_bytes},
    extract::{Request, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    middleware::Next,
    response::{IntoResponse, Response},
};
use serde_json::json;
use sha2::{Digest, Sha256};
use uuid::Uuid;

#[derive(Debug, Clone)]
pub struct ApiError {
    status: StatusCode,
    code: &'static str,
    detail: String,
    retry: Option<u64>,
    field: Option<&'static str>,
}

impl ApiError {
    pub fn new(status: u16, code: &'static str, detail: impl Into<String>) -> Self {
        Self {
            status: StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR),
            code,
            detail: detail.into(),
            retry: None,
            field: None,
        }
    }

    pub fn code(&self) -> &'static str {
        self.code
    }

    pub fn status(&self) -> StatusCode {
        self.status
    }

    pub fn retry(mut self, seconds: u64) -> Self {
        self.retry = Some(seconds);
        self
    }

    pub fn invalid(field: &'static str) -> Self {
        let mut error = Self::new(400, "VALIDATION_ERROR", "请求参数不合法");
        error.field = Some(field);
        error
    }

    pub(crate) fn render(self, id: &str, path: &str) -> Response {
        let title = match self.status.as_u16() {
            400 => "请求参数不合法",
            401 => "未登录",
            403 => "禁止访问",
            404 => "资源不存在",
            409 => "状态冲突",
            413 => "请求体过大",
            429 => "请求过于频繁",
            500 => "服务器内部错误",
            503 => "服务暂时不可用",
            _ => "请求失败",
        };

        let mut body = json!({
            "type": "about:blank",
            "title": title,
            "status": self.status.as_u16(),
            "detail": self.detail,
            "instance": path,
            "code": self.code,
            "requestId": id,
        });

        if let Some(field) = self.field {
            body["errors"] = json!([{
                "path": field,
                "message": match field {
                    "file" => r"Invalid string: must match pattern /^[a-f0-9]{64}\.json$/",
                    "org" | "project" | "channel" =>
                        "Too big: expected string to have <=63 characters",
                    _ => "Invalid parameter",
                },
            }]);
        }

        if self.status == StatusCode::TOO_MANY_REQUESTS {
            body["retryAfter"] = json!(self.retry.unwrap_or(60));
        }

        let mut res = (
            self.status,
            [
                (
                    header::CONTENT_TYPE,
                    "application/problem+json; charset=utf-8",
                ),
                (header::CACHE_CONTROL, "no-store"),
            ],
            Json(body),
        )
            .into_response();

        res.extensions_mut()
            .insert(crate::metrics::ErrorCode(self.code));

        if let Some(wait) = self.retry {
            res.headers_mut().insert(header::RETRY_AFTER, wait.into());
        }

        res
    }
}

impl std::fmt::Display for ApiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.code)
    }
}

impl std::error::Error for ApiError {}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let mut res = self.status.into_response();
        res.extensions_mut().insert(self);
        res
    }
}

impl From<tokio_postgres::Error> for ApiError {
    fn from(err: tokio_postgres::Error) -> Self {
        eprintln!(
            "Database error ({})",
            err.code().map_or("transport", |code| code.code())
        );
        Self::new(500, "INTERNAL_ERROR", "服务器内部错误")
    }
}

impl From<deadpool_postgres::PoolError> for ApiError {
    fn from(_: deadpool_postgres::PoolError) -> Self {
        eprintln!("Database connection unavailable");
        busy()
    }
}

pub(crate) fn request_id(headers: &HeaderMap) -> String {
    headers
        .get("x-request-id")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|v| {
            (1..=128).contains(&v.len())
                && v.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        })
        .map_or_else(|| Uuid::new_v4().to_string(), str::to_owned)
}

fn strong(tag: &str) -> &str {
    let tag = tag.trim();
    tag.strip_prefix("W/")
        .or_else(|| tag.strip_prefix("w/"))
        .unwrap_or(tag)
}

async fn conditional(mut response: Response, headers: &HeaderMap) -> Result<Response, ApiError> {
    if response.status() != StatusCode::OK
        || response
            .headers()
            .get(header::CACHE_CONTROL)
            .is_some_and(|s| s == "no-store")
    {
        return Ok(response);
    }

    if !response.headers().contains_key(header::ETAG) {
        let (mut parts, body) = response.into_parts();
        let data = to_bytes(body, 16 * 1024 * 1024)
            .await
            .map_err(|_| ApiError::new(500, "INTERNAL_ERROR", "服务器内部错误"))?;

        parts.headers.insert(
            header::ETAG,
            format!("\"{}\"", hex::encode(Sha256::digest(&data)))
                .parse()
                .unwrap(),
        );

        response = Response::from_parts(parts, Body::from(data));
    }

    let tag = response.headers()[header::ETAG]
        .to_str()
        .unwrap_or_default();

    let matched = headers
        .get_all(header::IF_NONE_MATCH)
        .iter()
        .filter_map(|s| s.to_str().ok())
        .flat_map(|s| s.split(','))
        .find(|candidate| candidate.trim() == "*" || strong(candidate) == strong(tag));

    if let Some(candidate) = matched {
        let weak = candidate.trim().starts_with("W/") && !tag.starts_with("W/");
        let (mut parts, _) = response.into_parts();
        parts.status = StatusCode::NOT_MODIFIED;
        parts.headers.remove(header::CONTENT_LENGTH);
        parts.headers.remove(header::CONTENT_TYPE);
        parts.headers.remove(header::CONTENT_DISPOSITION);

        if weak {
            weaken(&mut parts.headers);
        }

        return Ok(Response::from_parts(parts, Body::empty()));
    }

    Ok(response)
}

fn weaken(headers: &mut HeaderMap) {
    if let Some(tag) = headers.get(header::ETAG).and_then(|v| v.to_str().ok())
        && tag.starts_with('"')
        && let Ok(value) = format!("W/{tag}").parse()
    {
        headers.insert(header::ETAG, value);
    }
}

async fn serve(state: &AppState, mut req: Request, next: Next) -> Result<Response, ApiError> {
    if req.method() == Method::OPTIONS {
        return Ok((
            StatusCode::NO_CONTENT,
            [
                ("access-control-allow-methods", "GET,HEAD,POST,OPTIONS"),
                (
                    "access-control-allow-headers",
                    "Content-Type,If-None-Match,X-Request-Id,Authorization",
                ),
            ],
        )
            .into_response());
    }

    let probe = matches!(req.uri().path(), "/v3/health" | "/v3/ready");

    let budget = if probe {
        &state.limits.probes
    } else if req.uri().path().ends_with("/heartbeat") {
        &state.limits.heartbeat
    } else {
        &state.limits.budgets
    };

    let _permit = budget.try_acquire().map_err(|_| busy())?;
    let mut remaining = None;

    if !probe {
        let (count, retry) = state
            .limits
            .count(
                crate::limits::peer(&req, &state.config),
                &state.config.namespace,
            )
            .await;
        let limit = state.config.public_per_minute as u64;

        if count > limit {
            return Err(
                ApiError::new(429, "RATE_LIMITED", "请求过于频繁，请稍后重试").retry(retry),
            );
        }

        remaining = Some(limit - count);
    }

    let read = matches!(*req.method(), Method::GET | Method::HEAD);
    let headers = req.headers().clone();

    if req.method() == Method::HEAD {
        *req.method_mut() = Method::GET;
    }

    let mut response = next.run(req).await;

    if let Some(err) = response.extensions_mut().remove::<ApiError>() {
        return Err(err);
    }

    if read && !probe {
        response = conditional(response, &headers).await?;
    }

    if let Some(n) = remaining {
        response
            .headers_mut()
            .insert("x-ratelimit-limit", state.config.public_per_minute.into());

        response
            .headers_mut()
            .insert("x-ratelimit-remaining", n.into());
    }

    Ok(response)
}

pub async fn handle(State(state): State<AppState>, req: Request, next: Next) -> Response {
    let id = request_id(req.headers());
    let path = req.uri().path().to_owned();
    let mut res = serve(&state, req, next)
        .await
        .unwrap_or_else(|err| err.render(&id, &path));
    let headers = res.headers_mut();
    headers.insert("x-request-id", id.parse().unwrap());
    headers.insert(
        "x-content-type-options",
        HeaderValue::from_static("nosniff"),
    );
    headers.insert("referrer-policy", HeaderValue::from_static("no-referrer"));
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_ORIGIN,
        HeaderValue::from_static("*"),
    );

    headers.insert(
        header::ACCESS_CONTROL_EXPOSE_HEADERS,
        HeaderValue::from_static(
            "ETag,Content-Language,X-Request-Id,Content-Digest,X-ApiV3-Delegation,Link,Warning",
        ),
    );

    res
}

pub async fn finish(req: Request, next: Next) -> Response {
    let head = req.method() == Method::HEAD;
    let mut response = next.run(req).await;

    if response.headers().contains_key(header::CONTENT_ENCODING) {
        weaken(response.headers_mut());
    }

    if response.status() == StatusCode::NOT_MODIFIED
        && !response.headers().get_all(header::VARY).iter().any(|h| {
            h.to_str()
                .is_ok_and(|s| s.to_ascii_lowercase().contains("accept-encoding"))
        })
    {
        response
            .headers_mut()
            .append(header::VARY, HeaderValue::from_static("Accept-Encoding"));
    }

    if head {
        *response.body_mut() = Body::empty();
    }

    response
}
