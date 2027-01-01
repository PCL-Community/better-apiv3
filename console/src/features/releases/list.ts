import { queryOptions } from "@tanstack/react-query";

import { apiFetch } from "@/api/client";
import { queryString, type QueryOf, type ResultOf } from "@/api/contract";
import { projectKey } from "@/app/query-client";
import type { ProjectScope } from "@/features/projects/queries";

import { viewState } from "./model";

type Page = ResultOf<"plans">;
type Item = Page["items"][number];

function summary(item: Item) {
    const createdAt = new Date(item.createdAt);
    return item.kind === "draft"
        ? { ...item, createdAt }
        : {
              ...item,
              createdAt,
              state: viewState(item.state),
              publishedAt: item.publishedAt ? new Date(item.publishedAt) : null,
          };
}

export type ReleaseSummary = ReturnType<typeof summary>;

function selectPage(page: Page) {
    return { ...page, items: page.items.map(summary) };
}

export function releaseList(scope: ProjectScope, filters: QueryOf<"plans">) {
    return queryOptions({
        queryKey: [...projectKey(scope), "plans", "list", filters],
        queryFn: ({ signal }) =>
            apiFetch<Page>(`/control/projects/${scope.projectId}/plans${queryString(filters)}`, {
                signal,
            }),
        select: selectPage,
        staleTime: 10_000,
        gcTime: 60_000,
        refetchOnWindowFocus: true,
        refetchInterval: ({ state: { data } }) => {
            if (!data || filters.state === "draft") {
                return false;
            }
            if (
                (!data.previousCursor
                    && data.hasActive
                    && (filters.state === "published"
                        || filters.state === "cancelled"
                        || filters.state === "failed"))
                || data.items.some(
                    (item) =>
                        item.kind === "plan"
                        && !["published", "failed", "cancelled"].includes(viewState(item.state)),
                )
            ) {
                return 10_000;
            }
            return !data.previousCursor
                && data.channels.some(
                    (channel) =>
                        channel.scheduled && (!filters.channel || filters.channel === channel.id),
                )
                ? 60_000
                : false;
        },
    });
}
