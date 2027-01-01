import { queryOptions } from "@tanstack/react-query";

import { apiFetch } from "@/api/client";
import { queryString, type QueryOf, type ResultOf } from "@/api/contract";
import { projectKey } from "@/app/query-client";
import type { ProjectScope } from "@/features/projects/queries";

export type ChannelRepoPointerDto = ResultOf<"pointers">["items"][number];
export type RepoPackageDto = ResultOf<"packages">["items"][number];
export type RepoPublicationDto = ResultOf<"publications">["items"][number];

function distributionPath(scope: ProjectScope) {
    return `/control/projects/${scope.projectId}/distribution`;
}

export function repositoryPackages(
    scope: ProjectScope,
    channel: string | undefined,
    filters: QueryOf<"packages">,
) {
    return queryOptions({
        queryKey: [...projectKey(scope), "distribution", "packages", channel, filters],
        queryFn: async ({ signal }) => {
            const base = distributionPath(scope);
            const suffix = queryString(filters);
            if (channel) {
                const page = await apiFetch<ResultOf<"memberships">>(
                    `${base}/channels/${channel}/packages${suffix}`,
                    { signal },
                );
                return {
                    ...page,
                    items: page.items.map((row) => ({ ...row.package, addedAt: row.addedAt })),
                };
            }
            const page = await apiFetch<ResultOf<"packages">>(`${base}/packages${suffix}`, {
                signal,
            });
            return { ...page, items: page.items.map((item) => ({ ...item, addedAt: null })) };
        },
        staleTime: 15_000,
        gcTime: 60_000,
        refetchOnMount: true,
    });
}

export function repositorySnapshots(scope: ProjectScope, filters: QueryOf<"publications">) {
    return queryOptions({
        queryKey: [...projectKey(scope), "distribution", "snapshots", filters],
        queryFn: ({ signal }) =>
            apiFetch<ResultOf<"publications">>(
                `${distributionPath(scope)}/publications${queryString(filters)}`,
                { signal },
            ),
        staleTime: 15_000,
        gcTime: 60_000,
        refetchOnMount: true,
    });
}

export function repositoryPointers(scope: ProjectScope, channel: string) {
    return queryOptions({
        queryKey: [...projectKey(scope), "distribution", "pointers", channel],
        queryFn: ({ signal }) =>
            apiFetch<ResultOf<"pointers">>(
                `${distributionPath(scope)}/channels/${channel}/pointers`,
                { signal },
            ),
        staleTime: 10_000,
        refetchOnMount: true,
    });
}
