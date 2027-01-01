const formatters = new Map<string, Intl.DateTimeFormat>();

export function formatDateTime(value: string | Date | null | undefined, locale: string): string {
    if (!value) {
        return "—";
    }
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) {
        return "—";
    }
    let formatter = formatters.get(locale);
    if (!formatter) {
        formatter = new Intl.DateTimeFormat(locale, {
            dateStyle: "medium",
            timeStyle: "short",
            timeZone: "UTC",
        });
        formatters.set(locale, formatter);
    }
    return formatter.format(date);
}
