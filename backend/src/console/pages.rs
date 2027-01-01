use super::*;
use axum::{body::Bytes, response::IntoResponse};

// The console is a static single-page application: the Rust process serves one
// entry document for every console path and the client router resolves the
// route. The response headers keep the shell out of caches and restrict it to
// same-origin scripts and styles.
const POLICY: &str = "default-src 'self'; \
     base-uri 'none'; \
     style-src 'self' 'unsafe-inline'; \
     img-src 'self' data: https://avatars.githubusercontent.com; \
     frame-ancestors 'none'; \
     object-src 'none'; \
     form-action 'self' https://github.com; \
     script-src 'self'";

pub(super) fn router(c: &Control) -> anyhow::Result<Router> {
    let assets = &c.options.assets;
    let path = assets.join("index.html");
    let shell = std::fs::read_to_string(&path)
        .with_context(|| format!("Cannot load {}. Run bun run console:build.", path.display()))?;

    anyhow::ensure!(!shell.trim().is_empty(), "{} is empty", path.display());
    let html = Bytes::from(shell);

    let entry = get(move || {
        let html = html.clone();

        async move {
            (
                [
                    (
                        header::CONTENT_SECURITY_POLICY,
                        HeaderValue::from_static(POLICY),
                    ),
                    (
                        header::CONTENT_TYPE,
                        HeaderValue::from_static("text/html; charset=utf-8"),
                    ),
                    (
                        header::CACHE_CONTROL,
                        HeaderValue::from_static("private, no-store"),
                    ),
                    (header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY")),
                    (
                        header::REFERRER_POLICY,
                        HeaderValue::from_static("strict-origin-when-cross-origin"),
                    ),
                    (
                        header::X_CONTENT_TYPE_OPTIONS,
                        HeaderValue::from_static("nosniff"),
                    ),
                ],
                html,
            )
                .into_response()
        }
    });

    let app = Router::new()
        .route("/", get(|| async { Redirect::temporary("/admin") }))
        .route_service("/icon.svg", ServeFile::new(assets.join("icon.svg")))
        .route_service("/favicon.ico", ServeFile::new(assets.join("icon.svg")))
        .nest_service("/assets", ServeDir::new(assets.join("assets")))
        .route("/login", entry.clone())
        .route("/docs", entry.clone())
        .route("/admin", entry.clone())
        .route("/admin/docs", entry.clone())
        .route("/admin/{*rest}", entry);

    Ok(app)
}
