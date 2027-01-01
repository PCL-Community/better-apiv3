use super::*;
use axum::{body::Bytes, response::IntoResponse};
use base64::{Engine, engine::general_purpose::STANDARD};
use sha2::{Digest, Sha256};

fn policy(html: &str) -> HeaderValue {
    let mut policy = String::from(
        "default-src 'self'; \
         base-uri 'none'; \
         style-src 'self' 'unsafe-inline'; \
         img-src 'self' data: https://avatars.githubusercontent.com; \
         frame-ancestors 'none'; \
         object-src 'none'; \
         form-action 'self' https://github.com; \
         script-src 'self'",
    );

    for tag in html.split("<script").skip(1) {
        if let Some((attrs, body)) = tag.split_once('>')
            && !attrs.contains("src=")
            && let Some((code, _)) = body.split_once("</script>")
            && !code.is_empty()
        {
            policy.push_str(&format!(
                " 'sha256-{}'",
                STANDARD.encode(Sha256::digest(code))
            ));
        }
    }

    HeaderValue::from_str(&policy).expect("CSP script hashes")
}

pub(super) fn router(c: &Control) -> anyhow::Result<Router> {
    let assets = &c.options.assets;
    let path = assets.join("index.html");
    let shell = std::fs::read_to_string(&path)
        .with_context(|| format!("Cannot load {}. Run bun run console:build.", path.display()))?;

    anyhow::ensure!(!shell.trim().is_empty(), "{} is empty", path.display());
    let policy = policy(&shell);
    let html = Bytes::from(shell);

    let entry = get(move || {
        let html = html.clone();
        let csp = policy.clone();

        async move {
            (
                [
                    (header::CONTENT_SECURITY_POLICY, csp),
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

    let mut app = Router::new()
        .route("/", get(|| async { Redirect::temporary("/admin") }))
        .route_service("/icon.svg", ServeFile::new(assets.join("icon.svg")))
        .route_service("/favicon.ico", ServeFile::new(assets.join("icon.svg")))
        .nest_service("/assets", ServeDir::new(assets.join("assets")));

    let manifest = assets.join("pages.json");
    let pages: Vec<String> =
        serde_json::from_reader(std::fs::File::open(&manifest).with_context(|| {
            format!(
                "Cannot load {}. Run bun run console:build.",
                manifest.display()
            )
        })?)?;

    anyhow::ensure!(!pages.is_empty(), "Empty console manifest");
    for path in pages {
        anyhow::ensure!(
            matches!(path.as_str(), "/admin" | "/login" | "/docs") || path.starts_with("/admin/"),
            "Invalid console entry: {path}"
        );
        app = app.route(&path, entry.clone());
    }

    Ok(app)
}
