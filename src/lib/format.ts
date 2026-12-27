import { DEFAULT_UI_LOCALE } from "@/i18n/config";

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function getDateTimeFormatter(locale: string): Intl.DateTimeFormat {
    let formatter = formatterCache.get(locale);
    if (!formatter) {
        formatter = new Intl.DateTimeFormat(locale, {
            dateStyle: "medium",
            timeStyle: "short",
            timeZone: "UTC",
        });
        formatterCache.set(locale, formatter);
    }
    return formatter;
}

export function formatDateTime(
    value: string | Date | null | undefined,
    locale: string = DEFAULT_UI_LOCALE,
): string {
    if (!value) {
        return "—";
    }
    const date = value instanceof Date
        ? value
        : new Date(value);
    return Number.isNaN(date.getTime())
        ? "—"
        : getDateTimeFormatter(locale).format(date);
}

export function formatBytes(value: number): string {
    if (value >= 1024 * 1024 * 1024) {
        return `${(
            value / 1024 / 1024 / 1024
        ).toFixed(2)} GiB`;
    }
    if (value >= 1024 * 1024) {
        return `${(
            value / 1024 / 1024
        ).toFixed(1)} MiB`;
    }
    return `${Math.ceil(value / 1024)} KiB`;
}
