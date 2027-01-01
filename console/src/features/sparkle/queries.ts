import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";

import { apiFetch } from "@/api/client";
import { queryString, type QueryOf, type ResultOf } from "@/api/contract";
import { projectKey } from "@/app/query-client";
import type { ProjectScope } from "@/features/projects/queries";

export type SparklePublicationDto = ResultOf<"feeds">["items"][number];

export const feedStates = [
    "awaiting_signature",
    "verified",
    "rejected",
    "superseded",
    "draft",
] as const satisfies ReadonlyArray<QueryOf<"feeds">["state"]>;

export function feedStatus(scope: ProjectScope, channel?: string) {
    return queryOptions({
        queryKey: [...projectKey(scope), "distribution", "sparkle", "status", channel],
        queryFn: ({ signal }) =>
            apiFetch<ResultOf<"feedStatus">>(
                `/control/projects/${scope.projectId}/distribution/sparkle-status${queryString({ channel })}`,
                { signal },
            ),
        staleTime: 10_000,
    });
}

export function feedHistory(scope: ProjectScope, channel?: string, selected?: string) {
    const state = feedStates.find((value) => value === selected);
    const filters = { channel: channel || undefined, state };
    return infiniteQueryOptions({
        queryKey: [...projectKey(scope), "distribution", "sparkle", "history", filters],
        queryFn: ({ signal, pageParam }) =>
            apiFetch<ResultOf<"feeds">>(
                `/control/projects/${scope.projectId}/distribution/sparkle${queryString({
                    ...filters,
                    cursor: pageParam,
                })}`,
                { signal },
            ),
        initialPageParam: undefined as string | undefined,
        getNextPageParam: (page) => page.nextCursor ?? undefined,
        staleTime: 15_000,
        gcTime: 60_000,
    });
}
