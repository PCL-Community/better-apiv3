import {
    DEFAULT_LOCALE,
    getFallbackChain,
    normalizeLocale,
    SUPPORTED_LOCALE_CODES,
    type SupportedLocale,
} from "./locales";

export type LanguageRange = {
    tag: string;
    quality: number;
};

export type LocaleNegotiation = {
    requestedLocale: SupportedLocale;
    locale: SupportedLocale;
    fallbackUsed: boolean;
};

export type TranslationSelection = {
    locale: SupportedLocale;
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

export function negotiateLocale(input: {
    query?: string | null;
    acceptLanguage?: string | null;
    supported?: readonly string[];
    defaultLocale?: string | null;
}): LocaleNegotiation {
    const supported = new Set(
        (
            input.supported ?? SUPPORTED_LOCALE_CODES
        )
            .map((locale) => normalizeLocale(locale))
            .filter((locale): locale is SupportedLocale => Boolean(locale)),
    );

    const requestedDefault = normalizeLocale(input.defaultLocale) ?? DEFAULT_LOCALE;
    const defaultSupported = supported.has(requestedDefault)
        ? requestedDefault
        : (
            SUPPORTED_LOCALE_CODES.find((locale) => supported.has(locale)) ?? DEFAULT_LOCALE
        );

    const queryLocale = normalizeLocale(input.query);
    if (queryLocale && supported.has(queryLocale)) {
        return {
            requestedLocale: queryLocale,
            locale: queryLocale,
            fallbackUsed: false,
        };
    }

    for (const range of parseAcceptLanguage(input.acceptLanguage)) {
        if (range.tag === "*") {
            return {
                requestedLocale: defaultSupported,
                locale: defaultSupported,
                fallbackUsed: false,
            };
        }

        const normalized = normalizeLocale(range.tag);
        if (normalized && supported.has(normalized)) {
            return {
                requestedLocale: normalized,
                locale: normalized,
                fallbackUsed: false,
            };
        }
    }

    return {
        requestedLocale: defaultSupported,
        locale: defaultSupported,
        fallbackUsed: false,
    };
}

export function selectTranslationLocale(input: {
    requestedLocale: string;
    availableLocales: readonly string[];
    projectDefaultLocale?: string | null;
}): TranslationSelection | null {
    const requested = normalizeLocale(input.requestedLocale) ?? DEFAULT_LOCALE;
    const available = new Set(
        input.availableLocales
            .map((locale) => normalizeLocale(locale))
            .filter((locale): locale is SupportedLocale => Boolean(locale)),
    );

    for (const candidate of getFallbackChain(requested)) {
        if (available.has(candidate)) {
            return {
                locale: candidate,
                fallbackUsed: candidate !== requested,
            };
        }
    }

    const projectDefault = normalizeLocale(input.projectDefaultLocale) ?? DEFAULT_LOCALE;
    if (available.has(projectDefault)) {
        return {
            locale: projectDefault,
            fallbackUsed: projectDefault !== requested,
        };
    }

    const firstAvailable = SUPPORTED_LOCALE_CODES.find((locale) => available.has(locale));
    return firstAvailable
        ? {
            locale: firstAvailable,
            fallbackUsed: firstAvailable !== requested,
        }
        : null;
}
