use icu_locale::{Locale, LocaleCanonicalizer, LocaleExpander};

pub(crate) fn normalize_locale(tag: &str) -> Option<String> {
    let tag = tag.trim();

    if tag.is_empty() || tag.len() > 35 || matches!(tag, "toString" | "valueOf") {
        return None;
    }

    let mut locale = tag.replace('_', "-").parse::<Locale>().ok()?;
    LocaleCanonicalizer::new_extended().canonicalize(&mut locale);
    let normalized = locale.to_string();

    (normalized.len() <= 35).then_some(normalized)
}

fn ranges(header: &str) -> Vec<&str> {
    let mut tags = Vec::new();

    for item in header.split(',') {
        let mut parts = item.split(';');
        let tag = parts.next().unwrap_or_default().trim();
        let mut quality = 1.0;

        for parameter in parts {
            if let Some((key, raw)) = parameter.trim().split_once('=')
                && key.eq_ignore_ascii_case("q")
                && let Ok(value) = raw.trim().parse::<f64>()
                && (0.0..=1.0).contains(&value)
            {
                quality = value;
            }
        }

        if quality > 0.0 {
            tags.push((quality, tag));
        }
    }

    tags.sort_by(|a, b| b.0.total_cmp(&a.0));

    tags.into_iter()
        .map(|(_, tag)| tag)
        .take_while(|tag| *tag != "*")
        .collect()
}

fn request_tag(query: Option<&str>, header: &str, supported: &[String], default: &str) -> String {
    let mut first = None;

    for tag in query
        .into_iter()
        .chain(ranges(header))
        .filter_map(normalize_locale)
    {
        let language = tag.split('-').next();

        if supported
            .iter()
            .any(|candidate| candidate.split('-').next() == language)
        {
            return tag;
        }

        first.get_or_insert(tag);
    }

    first.unwrap_or_else(|| default.to_owned())
}

pub(super) struct Languages {
    pub requested: String,
    pub preference: Vec<String>,
}

impl Languages {
    pub fn negotiate(
        query: Option<&str>,
        header: &str,
        supported: &[String],
        default: &str,
    ) -> Self {
        let requested = request_tag(query, header, supported, default);
        let mut preference = supported.to_vec();

        if let Ok(locale) = requested.parse::<Locale>() {
            let expander = LocaleExpander::new_extended();
            let base = locale.id.to_string();
            let language = locale.id.language;
            let mut expanded = locale.id;
            expander.maximize(&mut expanded);
            let maximized = expanded.to_string();

            preference.sort_by_cached_key(|candidate| {
                if candidate == &requested {
                    return 0;
                }

                if candidate == &base {
                    return 1;
                }

                if candidate == &maximized {
                    return 2;
                }

                if let Ok(mut locale) = candidate.parse::<Locale>()
                    && locale.id.language == language
                {
                    expander.maximize(&mut locale.id);

                    return if locale.id.script == expanded.script {
                        3
                    } else {
                        4
                    };
                }

                if candidate == default { 5 } else { 6 }
            });
        }

        Self {
            requested,
            preference,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preference_matches_project_scripts_then_default_then_project_order() {
        let supported = ["zh-CN", "pt-PT", "zh-TW", "pt-BR", "de"].map(String::from);
        let choices = Languages::negotiate(Some("zh-Hant-HK"), "pt-BR", &supported, "de");
        assert_eq!(choices.requested, "zh-Hant-HK");
        assert_eq!(
            choices.preference,
            ["zh-TW", "zh-CN", "de", "pt-PT", "pt-BR"]
        );
        assert_eq!(normalize_locale(" pt_br ").as_deref(), Some("pt-BR"));
        assert_eq!(normalize_locale("iw").as_deref(), Some("he"));
        assert_eq!(normalize_locale("en/US"), None);
    }

    #[test]
    fn query_and_weighted_language_ranges_preserve_unsupported_request() {
        let supported = ["zh-CN", "ja", "en-US"].map(String::from);
        let select = |query, header| Languages::negotiate(query, header, &supported, "en-US");
        assert_eq!(
            select(Some("de"), "en;q=0.5, ja-JP, zh;q=0").requested,
            "ja-JP"
        );
        assert_eq!(select(None, "ja;q=0, en;q=0.2, *;q=0.9").requested, "en-US");
        let choices = select(Some("fr-CA"), "es-MX");
        assert_eq!(choices.requested, "fr-CA");
        assert_eq!(choices.preference[0], "en-US");
    }
}
