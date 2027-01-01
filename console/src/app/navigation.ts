import { useBlocker } from "@tanstack/react-router";

import { ApiClientError } from "@/api/errors";

export function searchFields<const K extends string>(
    values: Record<string, unknown>,
    ...keys: K[]
) {
    const search: Partial<Record<K, string>> = {};
    for (const key of keys) {
        if (typeof values[key] === "string") {
            search[key] = values[key];
        }
    }
    return search;
}

export function notFound(): never {
    throw new ApiClientError(404, "NOT_FOUND", "Not found");
}

export function parseSearch(search: string) {
    return Object.fromEntries(new URLSearchParams(search));
}

export function stringifySearch(values: Record<string, unknown>) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(values)) {
        if (typeof value === "string") {
            query.set(key, value);
        }
    }

    return query.size ? `?${query}` : "";
}

export function useUnsavedChanges(dirty: boolean) {
    return useBlocker({
        disabled: !dirty,
        withResolver: true,
        shouldBlockFn: ({ current, next }) =>
            current.pathname !== next.pathname
            || stringifySearch(current.search) !== stringifySearch(next.search),
    });
}
