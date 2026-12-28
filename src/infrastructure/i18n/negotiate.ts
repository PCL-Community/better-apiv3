import { DEFAULT_LOCALE, normalizeProjectLocale } from "./locales";

export type LanguageRange = {
    tag: string;
    quality: number;
};

export type LocaleNegotiation = {
    requestedLocale: string;
    locale: string;
    fallbackUsed: boolean;
};

export type TranslationSelection = {
    locale: string;
    fallbackUsed: boolean;
};

export function parseAcceptLanguage(header: string | null | undefined): LanguageRange[] {
    if (!header) {
        return [];
    }

    const ranges: LanguageRange[] = [];
    for (const part of header.split(",")) {
        const [rawTag, ...params] = part.trim().split(";");
        if (!rawTag) {
            continue;
        }

        let quality = 1;
        for (const param of params) {
            const [rawKey, rawValue] = param.trim().split("=");
            if (rawKey?.toLowerCase() === "q" && rawValue) {
                const parsed = Number.parseFloat(rawValue);
                if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 1) {
                    quality = parsed;
                }
            }
        }

        if (quality <= 0) {
            continue;
        }

        ranges.push({ tag: rawTag.trim(), quality });
    }

    return ranges.sort((a, b) => b.quality - a.quality);
}

function matchLocale(requested: string, supported: readonly string[]): string | undefined {
    if (supported.includes(requested)) {
        return requested;
    }
    const locale = new Intl.Locale(requested);
    const variants = supported.filter(
        (tag) => tag === locale.language || tag.startsWith(`${locale.language}-`),
    );
    const preferred = locale.maximize();
    return (
        variants.find((tag) => tag === locale.baseName)
        ?? variants.find((tag) => tag === preferred.baseName)
        ?? variants.find((tag) => new Intl.Locale(tag).maximize().script === preferred.script)
        ?? variants[0]
    );
}

export function negotiateLocale(input: {
    query?: string | null;
    acceptLanguage?: string | null;
    supported: readonly string[];
    defaultLocale?: string | null;
}): LocaleNegotiation {
    const { supported } = input;
    const fallback =
        input.defaultLocale && supported.includes(input.defaultLocale)
            ? input.defaultLocale
            : (supported[0] ?? DEFAULT_LOCALE);

    let firstRequested: string | undefined;

    function resolve(tag: string | null | undefined): LocaleNegotiation | null {
        const requestedLocale = normalizeProjectLocale(tag);
        if (!requestedLocale) {
            return null;
        }
        firstRequested ??= requestedLocale;
        const locale = matchLocale(requestedLocale, supported);
        return locale
            ? { requestedLocale, locale, fallbackUsed: locale !== requestedLocale }
            : null;
    }

    const query = resolve(input.query);
    if (query) {
        return query;
    }
    for (const range of parseAcceptLanguage(input.acceptLanguage)) {
        if (range.tag === "*") {
            break;
        }
        const match = resolve(range.tag);
        if (match) {
            return match;
        }
    }
    return {
        requestedLocale: firstRequested ?? fallback,
        locale: fallback,
        fallbackUsed: firstRequested !== undefined && firstRequested !== fallback,
    };
}

export function selectTranslationLocale(input: {
    requestedLocale: string;
    availableLocales: readonly string[];
    projectDefaultLocale?: string | null;
}): TranslationSelection | null {
    const { availableLocales, projectDefaultLocale, requestedLocale } = input;
    const locale =
        matchLocale(requestedLocale, availableLocales)
        ?? availableLocales.find((tag) => tag === projectDefaultLocale)
        ?? availableLocales[0];
    return locale ? { locale, fallbackUsed: locale !== requestedLocale } : null;
}
