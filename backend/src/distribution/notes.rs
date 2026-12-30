use super::{Reply, invalid, project_missing, respond, sparkle::require_feed};
use crate::{AppState, content::normalize_locale, http::ApiError};
use axum::{
    extract::{Path, State},
    http::Response,
};
use pulldown_cmark::{Event, LinkType, Options, Parser, Tag, html};
use url::Url;
use uuid::Uuid;

const CSP: &str = "default-src 'none'; img-src https:; style-src 'unsafe-inline'; \
                   base-uri 'none'; form-action 'none'";

pub(super) async fn page(
    State(state): State<AppState>,
    Path((org, project, release, file)): Path<(String, String, String, String)>,
) -> Reply {
    let id = Uuid::parse_str(&release).map_err(|_| invalid())?;
    let locale = file
        .strip_suffix(".html")
        .and_then(normalize_locale)
        .ok_or_else(invalid)?;

    let row = state
        .db
        .get()
        .await?
        .query_opt(
            "SELECT f.enabled, f.title, r.version,
                    coalesce(r.published_at <= now(), false) OR EXISTS (
                        SELECT 1 FROM sparkle_publications s
                        WHERE s.release_id = r.id AND s.project_id = p.id
                          AND s.published_at <= now()
                    ) AS visible,
                    n.markdown
             FROM projects p
             JOIN organizations o ON o.id = p.organization_id
             LEFT JOIN sparkle_feeds f ON f.project_id = p.id
             LEFT JOIN release_descriptions r ON r.project_id = p.id AND r.id = $3
             LEFT JOIN release_notes n ON n.release_id = r.id
                 AND n.locale = $4 AND n.locale = ANY(p.locales)
             WHERE o.slug = $1 AND p.slug = $2 AND p.visibility = 'public'",
            &[&org, &project, &id, &locale],
        )
        .await?
        .ok_or_else(project_missing)?;

    require_feed(row.get("enabled"))?;
    let version = row
        .get::<_, Option<&str>>("version")
        .ok_or_else(|| ApiError::new(404, "RELEASE_NOT_FOUND", "版本不存在"))?;

    if !row.get::<_, bool>("visible") {
        return Err(ApiError::new(404, "RELEASE_NOT_PUBLIC", "版本尚未发布"));
    }

    let notes = row
        .get::<_, Option<&str>>("markdown")
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| ApiError::new(404, "RELEASE_NOTES_NOT_FOUND", "该语言的发布说明不存在"))?;
    let title: &str = row.get("title");
    let html = render(&format!("{title} {version}"), &locale, notes);

    respond(
        Response::builder()
            .header("content-type", "text/html; charset=utf-8")
            .header("content-language", &locale)
            .header(
                "cache-control",
                "public, max-age=300, stale-while-revalidate=60",
            )
            .header("content-security-policy", CSP)
            .header("x-content-type-options", "nosniff"),
        html,
    )
}

fn escaped(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

pub(crate) fn release_body(notes: &str) -> String {
    let text = notes.trim_start();

    if text
        .get(..9)
        .is_some_and(|v| v.eq_ignore_ascii_case("<summary>"))
        && let Some(end) = text.to_ascii_lowercase().find("</summary>")
    {
        let details = text[end + 10..].trim_start_matches(['\r', '\n']);

        if !details.trim().is_empty() {
            return markdown(details);
        }

        let description = text[9..end]
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&amp;", "&");
        return format!("<p>{}</p>", escaped(&description).replace('\n', "<br />\n"));
    }

    markdown(notes)
}

fn markdown(source: &str) -> String {
    let options = Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH;

    let events = Parser::new_ext(source, options).filter_map(|mut event| {
        match &mut event {
            Event::Html(_) | Event::InlineHtml(_) => return None,
            Event::Start(Tag::Link {
                dest_url,
                link_type,
                ..
            }) => {
                if *link_type != LinkType::Email
                    && !Url::parse(dest_url)
                        .is_ok_and(|url| matches!(url.scheme(), "https" | "http" | "mailto"))
                {
                    *dest_url = "".into();
                }
            }
            Event::Start(Tag::Image { dest_url, .. }) => {
                if !Url::parse(dest_url).is_ok_and(|url| url.scheme() == "https") {
                    *dest_url = "".into();
                }
            }
            Event::SoftBreak => return Some(Event::HardBreak),
            _ => {}
        }

        Some(event)
    });
    let mut result = String::new();
    html::push_html(&mut result, events);

    result.replace(
        "<a href=\"",
        "<a target=\"_blank\" rel=\"nofollow noopener noreferrer\" href=\"",
    )
}

fn render(title: &str, locale: &str, notes: &str) -> String {
    let lang = escaped(locale);
    let title = escaped(title);
    let body = release_body(notes);

    format!(
        r#"<!doctype html>
<html lang="{lang}">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="{CSP}" />
<title>{title}</title>
<style>body{{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;line-height:1.55;margin:16px;color:#1f2328}}pre,code{{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;background:#f6f8fa;border-radius:4px}}pre{{padding:10px;overflow-x:auto}}code{{padding:2px 4px}}</style>
</head>
<body>
{body}
</body>
</html>
"#
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shows_only_details_or_plain_summary() {
        let notes = "<summary>**literal** &amp; &lt;a&gt;</summary>";
        assert_eq!(release_body(notes), "<p>**literal** &amp; &lt;a&gt;</p>");
        let detailed = release_body(&format!("{notes}\r\n\r\n# Full\n\n- Item"));
        assert!(detailed.contains("<h1>Full</h1>") && detailed.contains("<li>Item</li>"));
        assert!(!detailed.contains("literal"));
    }

    #[test]
    fn only_allows_safe_markdown_links_and_https_images() {
        let page = render(
            "</title><script>",
            "en",
            "<script>unwanted</script>\n\n[ok](https://example.com) [bad](javascript:bad) \
             ![pic](http://blocked.example) ![visible](https://visible.example)",
        );

        assert!(page.contains("https://example.com") && page.contains("https://visible.example"));

        for forbidden in ["<script>", "unwanted", "javascript:", "blocked.example"] {
            assert!(!page.contains(forbidden));
        }
    }
}
