export type FilterOption = { value: string; label?: string };
export type FilterField = {
    /** Stable, untranslated query key. */
    key: string;
    /** Localized explanation shown after the key. */
    label: string;
    options?: readonly FilterOption[];
    /** Options are normally an allowlist. Enable for suggestion-only catalogs. */
    allowCustomValue?: boolean;
    maxLength?: number;
    required?: boolean;
};
export type FilterIssue = "quote" | "field" | "duplicate" | "value" | "operator" | "length";
export type FilterToken = { text: string; start: number; end: number };

export function filterQueryTokens(source: string): FilterToken[] {
    return [...source.matchAll(/(?:[^\s"\\]|\\.|"(?:\\.|[^"\\])*"?)+/g)].map((match) => ({
        text: match[0],
        start: match.index,
        end: match.index + match[0].length,
    }));
}

export function quoteFilterValue(value: string) {
    return /\s|"|\\/.test(value) ? JSON.stringify(value) : value;
}

function decodeValue(value: string): string | undefined {
    if (!value.includes('"')) {
        return value;
    }
    try {
        const decoded: unknown = JSON.parse(value);
        return typeof decoded === "string" ? decoded : undefined;
    } catch {
        return undefined;
    }
}

export function parseFilterQuery(
    source: string,
    fields: readonly FilterField[],
    textKey?: string,
): {
    filters: Record<string, string>;
    issue?: FilterIssue;
} {
    const filters: Record<string, string> = Object.fromEntries(fields.map(({ key }) => [key, ""]));
    if (textKey) {
        filters[textKey] = "";
    }
    const words: string[] = [];
    const seen = new Set<string>();
    const tokens = filterQueryTokens(source);
    let previousAnd = true;
    for (const [index, { text }] of tokens.entries()) {
        if (text === "AND") {
            if (previousAnd || index === tokens.length - 1) {
                return { filters, issue: "operator" };
            }
            previousAnd = true;
            continue;
        }
        previousAnd = false;
        const colon = text.startsWith('"') ? -1 : text.indexOf(":");
        const value = decodeValue(colon < 0 ? text : text.slice(colon + 1));
        if (value === undefined) {
            return { filters, issue: "quote" };
        }
        if (colon < 0) {
            if (!textKey) {
                return { filters, issue: "field" };
            }
            words.push(value);
            continue;
        }
        const key = text.slice(0, colon);
        const field = fields.find((field) => field.key === key);
        if (!field) {
            return { filters, issue: "field" };
        }
        if (seen.has(key)) {
            return { filters, issue: "duplicate" };
        }
        seen.add(key);
        if (
            !value
            || (field.options
                && !field.allowCustomValue
                && !field.options.some((option) => option.value === value))
        ) {
            return { filters, issue: "value" };
        }
        if (key === textKey) {
            words.push(value);
        } else {
            filters[key] = value;
        }
    }
    if (textKey) {
        filters[textKey] = words.join(" ").trim();
    }
    if (fields.some(({ key, required }) => required && !filters[key])) {
        return { filters, issue: "value" };
    }
    if (
        fields.some(
            ({ key, maxLength }) => maxLength !== undefined && filters[key].length > maxLength,
        )
    ) {
        return { filters, issue: "length" };
    }
    return { filters };
}

export function formatFilterQuery(values: Record<string, string | undefined>) {
    return Object.entries(values)
        .filter(([, value]) => value)
        .map(([key, value]) => `${key}:${quoteFilterValue(value!)}`)
        .join(" ");
}

export function filterCompletions(source: string, cursor: number, fields: readonly FilterField[]) {
    const tokens = filterQueryTokens(source);
    const token = tokens.find((token) => token.start <= cursor && token.end >= cursor);
    const prefix = token ? source.slice(token.start, cursor) : "";
    const colon = prefix.indexOf(":");
    const used = tokens.filter((item) => item !== token).map(({ text }) => text.split(":")[0]);
    const candidates =
        colon < 0
            ? fields
                  .filter(({ key }) => key.startsWith(prefix) && !used.includes(key))
                  .map(({ key, label }) => ({
                      value: `${key}:`,
                      label,
                  }))
            : (fields.find(({ key }) => key === prefix.slice(0, colon))?.options ?? [])
                  .filter(({ value }) =>
                      value.startsWith(prefix.slice(colon + 1).replace(/^"/, "")),
                  )
                  .map(({ value, label }) => ({
                      value: `${prefix.slice(0, colon)}:${quoteFilterValue(value)}`,
                      label,
                  }));
    return { token, candidates };
}
