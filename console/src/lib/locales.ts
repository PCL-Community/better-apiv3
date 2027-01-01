export const MAX_PROJECT_LOCALES = 100;

export function normalizeLocale(input: string | null | undefined): string | null {
    const tag = input?.trim().replaceAll("_", "-");
    if (!tag || tag.length > 35 || Object.hasOwn(Object.prototype, tag)) {
        return null;
    }
    try {
        const [canonical] = Intl.getCanonicalLocales(tag);
        return canonical && canonical.length <= 35 ? canonical : null;
    } catch {
        return null;
    }
}

export function localeLabel(code: string, uiLocale: string): string {
    try {
        return new Intl.DisplayNames([uiLocale], { type: "language" }).of(code) ?? code;
    } catch {
        return code;
    }
}
