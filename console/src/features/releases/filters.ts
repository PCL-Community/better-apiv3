export const states = ["all", "draft", "processing", "published", "failed", "cancelled"] as const;
export const searchLimit = 256;
export type ReleaseQuery = Record<string, string | string[] | undefined>;

export function releaseFilters({ state, q, channel, cursor }: Record<string, unknown>) {
    return {
        cursor: typeof cursor === "string" ? cursor : "",
        state: states.find((value) => value === state) ?? "all",
        q: typeof q === "string" ? q.slice(0, searchLimit) : "",
        channel:
            typeof channel === "string"
            && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(channel)
                ? channel
                : "",
    };
}

export type ReleaseFilters = ReturnType<typeof releaseFilters>;

export function filterSuffix(filters: ReleaseFilters, editor?: "new" | { draft: string }) {
    const params = new URLSearchParams();
    if (editor && editor !== "new") {
        params.set("draft", editor.draft);
    }
    if (filters.state !== "all") {
        params.set("state", filters.state);
    }
    if (filters.q) {
        params.set("q", filters.q);
    }
    if (filters.cursor) {
        params.set("cursor", filters.cursor);
    }
    if (filters.channel) {
        params.set("channel", filters.channel);
        if (editor) {
            params.set("filterChannel", filters.channel);
        }
    }
    return params.size ? `?${params.toString()}` : "";
}
