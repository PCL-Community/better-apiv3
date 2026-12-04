const dateTimeFormatter = new Intl.DateTimeFormat("zh-CN", {
    dateStyle: "medium",
    timeStyle: "short",
});

export function formatDateTime(value: string | Date | null | undefined): string {
    if (!value) {
        return "—";
    }
    const date = value instanceof Date
        ? value
        : new Date(value);
    return Number.isNaN(date.getTime())
        ? "—"
        : dateTimeFormatter.format(date);
}
