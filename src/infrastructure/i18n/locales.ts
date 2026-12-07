export const DEFAULT_LOCALE = "zh-CN" as const;

export const SUPPORTED_LOCALES = [
    { code: "zh-CN", label: "简体中文" },
    { code: "zh-TW", label: "繁體中文" },
    { code: "en-US", label: "English (US)" },
    { code: "en-GB", label: "English (UK)" },
    { code: "ja-JP", label: "日本語" },
    { code: "fr-FR", label: "Français" },
    { code: "es-ES", label: "Español" },
] as const;

export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number]["code"];

export const SUPPORTED_LOCALE_CODES = SUPPORTED_LOCALES.map((item) => item.code);

const FALLBACK_CHAINS: Record<SupportedLocale, readonly SupportedLocale[]> = {
    "zh-CN": ["zh-CN"],
    "zh-TW": ["zh-TW", "zh-CN"],
    "en-US": ["en-US", "zh-CN"],
    "en-GB": ["en-GB", "en-US", "zh-CN"],
    "ja-JP": ["ja-JP", "en-US", "zh-CN"],
    "fr-FR": ["fr-FR", "en-US", "zh-CN"],
    "es-ES": ["es-ES", "en-US", "zh-CN"],
};

const ALIASES = new Map<string, SupportedLocale>([
    ["zh", "zh-CN"],
    ["zh-cn", "zh-CN"],
    ["zh-hans", "zh-CN"],
    ["zh-hans-cn", "zh-CN"],
    ["zh-sg", "zh-CN"],
    ["zh-tw", "zh-TW"],
    ["zh-hant", "zh-TW"],
    ["zh-hant-tw", "zh-TW"],
    ["zh-hk", "zh-TW"],
    ["zh-mo", "zh-TW"],
    ["en", "en-US"],
    ["en-us", "en-US"],
    ["en-gb", "en-GB"],
    ["ja", "ja-JP"],
    ["ja-jp", "ja-JP"],
    ["fr", "fr-FR"],
    ["fr-fr", "fr-FR"],
    ["es", "es-ES"],
    ["es-es", "es-ES"],
]);

export function normalizeLocale(input: string | null | undefined): SupportedLocale | null {
    if (!input) {
        return null;
    }

    const normalized = input.trim().replace(/_/g, "-").toLowerCase();
    if (!normalized) {
        return null;
    }

    const direct = ALIASES.get(normalized);
    if (direct) {
        return direct;
    }

    if (normalized.startsWith("zh-hans")) {
        return "zh-CN";
    }
    if (normalized.startsWith("zh-hant")) {
        return "zh-TW";
    }

    const language = normalized.split("-")[0];
    return language
        ? (
            ALIASES.get(language) ?? null
        )
        : null;
}

export function isSupportedLocale(input: string | null | undefined): input is SupportedLocale {
    return normalizeLocale(input) !== null;
}

export function getFallbackChain(locale: string | null | undefined): readonly SupportedLocale[] {
    const normalized = normalizeLocale(locale) ?? DEFAULT_LOCALE;
    return FALLBACK_CHAINS[normalized];
}

export function getLocaleLabel(locale: SupportedLocale): string {
    return SUPPORTED_LOCALES.find((item) => item.code === locale)?.label ?? locale;
}
