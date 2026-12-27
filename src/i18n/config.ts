export const UI_LOCALES = ["zh-CN", "en-US"] as const;

export type UiLocale = (typeof UI_LOCALES)[number];

export const DEFAULT_UI_LOCALE: UiLocale = "zh-CN";

export { LOCALE_COOKIE as UI_LOCALE_COOKIE } from "@/lib/browser-settings";

export const UI_LOCALE_LABELS: Record<UiLocale, { label: string; shortLabel: string }> = {
    "zh-CN": { label: "简体中文", shortLabel: "中文" },
    "en-US": { label: "English", shortLabel: "EN" },
};

export function normalizeUiLocale(input: string | null | undefined): UiLocale | null {
    if (!input) {
        return null;
    }
    const normalized = input.trim().replace(/_/g, "-").toLowerCase();
    if (!normalized) {
        return null;
    }
    if (normalized === "zh" || normalized.startsWith("zh-")) {
        return "zh-CN";
    }
    if (normalized === "en" || normalized.startsWith("en-")) {
        return "en-US";
    }
    return null;
}

export function negotiateUiLocaleFromHeader(
    acceptLanguage: string | null | undefined,
): UiLocale {
    if (!acceptLanguage) {
        return DEFAULT_UI_LOCALE;
    }

    const candidates = acceptLanguage
        .split(",")
        .map((part, index) => {
            const [tagPart, ...params] = part.trim().split(";");
            const tag = tagPart?.trim() ?? "";
            let q = 1;
            for (const param of params) {
                const [key, rawValue] = param.trim().split("=");
                if (key === "q" && rawValue !== undefined) {
                    const parsed = Number(rawValue);
                    if (!Number.isNaN(parsed)) {
                        q = parsed;
                    }
                }
            }
            return { tag, q, index };
        })
        .filter((item) => item.tag && item.q > 0)
        .sort((a, b) => (
            b.q !== a.q
                ? b.q - a.q
                : a.index - b.index
        ));

    for (const candidate of candidates) {
        const matched = normalizeUiLocale(candidate.tag);
        if (matched) {
            return matched;
        }
    }

    return DEFAULT_UI_LOCALE;
}
