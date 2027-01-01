import { queryOptions, useMutation } from "@tanstack/react-query";

import { apiFetch, post } from "@/api/client";
import {
    queryString,
    type Payload,
    type QueryOf,
    type ResultOf,
    type Schema,
} from "@/api/contract";
import {
    invalidateProject,
    projectKey,
    queryClient,
    writeOutcomeUnknown,
} from "@/app/query-client";
import type { ProjectScope } from "@/features/projects/queries";

export type AnnouncementDto = ResultOf<"announcements">["items"][number];
export type AnnouncementAction = AnnouncementDetailDto["translations"][number]["actions"][number];

type Item = ResultOf<"announcement">;
export type AnnouncementFilters = QueryOf<"announcements">;

export function announcementFilters(params: Record<string, unknown>): AnnouncementFilters {
    const state = (["draft", "published", "archived"] as const).find(
        (value) => value === params.state,
    );
    const search =
        typeof params.search === "string" && params.search
            ? params.search.slice(0, 256)
            : undefined;
    const cursor = typeof params.cursor === "string" ? params.cursor : undefined;
    return { state, search, scope: search ? "titles" : undefined, cursor };
}

export function announcements(scope: ProjectScope, filters: AnnouncementFilters) {
    return queryOptions({
        queryKey: [...projectKey(scope), "announcements", "list", filters],
        queryFn: ({ signal }) =>
            apiFetch<ResultOf<"announcements">>(
                `/control/projects/${scope.projectId}/announcements${queryString(filters)}`,
                { signal },
            ),
        staleTime: 10_000,
        gcTime: 60_000,
    });
}

export function announcement(scope: ProjectScope, id: string) {
    return queryOptions({
        queryKey: [...projectKey(scope), "announcements", "detail", id],
        queryFn: ({ signal }) =>
            apiFetch<Item>(`/control/projects/${scope.projectId}/announcements/${id}`, {
                signal,
            }),
        staleTime: 0,
        select: (item) => detail(scope.orgId, scope.projectId, item),
    });
}

function detail(organizationId: string, projectId: string, item: Item) {
    const { schedule, version } = item;

    return {
        organizationId,
        projectId,
        id: version.id,
        state: item.state,
        publishedAt: item.published_at,
        pinned: schedule.pinned,
        startsAt: schedule.starts_at,
        endsAt: schedule.ends_at,
        scopeChannels: schedule.channels,
        scopePlatforms: schedule.platforms,
        scopePackages: schedule.packages,
        rowVersion: version.revision,
        sourceVersion: version.source_revision,
        translations: item.translations.map((t) => ({
            locale: t.locale,
            title: t.title,
            bodyMarkdown: t.body_markdown,
            actions: t.actions,
            sourceVersion: t.source_revision,
            reviewedAt: t.reviewed_at,
            stale: t.source_revision < version.source_revision,
        })),
    };
}

export type AnnouncementDetailDto = ReturnType<typeof detail>;
type ContentEdit = Payload<"changeContent">;
type ChangeResult = Extract<ResultOf<"changeContent">, { item: Item }>;

function afterChange(scope: ProjectScope, id?: string) {
    return async (result: ChangeResult | void, error: Error | null) => {
        if (error && !writeOutcomeUnknown(error)) {
            return;
        }

        if (result) {
            queryClient.setQueriesData<Item>(
                { queryKey: announcement(scope, result.id).queryKey, exact: true },
                (previous) =>
                    previous && previous.version.revision > result.item.version.revision
                        ? previous
                        : result.item,
            );
        } else if (id) {
            await queryClient.invalidateQueries({
                queryKey: announcement(scope, id).queryKey,
                refetchType: "none",
            });
        }

        await Promise.all([
            queryClient.invalidateQueries({
                queryKey: [...projectKey(scope), "announcements", "list"],
            }),
            invalidateProject(scope, "overview", "locale-usage"),
        ]);
    };
}

export function useCreateAnnouncement(scope: ProjectScope) {
    return useMutation({
        mutationFn: () =>
            post<ChangeResult>(`/control/projects/${scope.projectId}/content`, {
                kind: "create_announcement",
                settings: {},
            } satisfies ContentEdit),
        onSettled: afterChange(scope),
    });
}

type Update =
    | { kind: "publish" | "archive"; revision: number }
    | { kind: "remove_translation"; locale: string; revision: number }
    | {
          kind: "save_announcement";
          revision: number;
          settings?: Item["schedule"];
          translation?: Schema["Translation"];
      };

export function useAnnouncementEditor(current: AnnouncementDetailDto) {
    const { organizationId: orgId, projectId, id, rowVersion } = current;
    const scope = { orgId, projectId };
    const endpoint = `/control/projects/${projectId}/content`;
    const save = useMutation({
        mutationFn: (update: Update) =>
            post<ChangeResult>(endpoint, { ...update, id } satisfies ContentEdit),
        onSettled: afterChange(scope, id),
    });
    const remove = useMutation({
        mutationFn: () =>
            post<void>(endpoint, {
                kind: "delete_draft",
                id,
                revision: rowVersion,
            } satisfies ContentEdit),
        onSettled: afterChange(scope, id),
    });

    return {
        async updateAnnouncement(update: Update) {
            const result = await save.mutateAsync(update);
            return detail(orgId, projectId, result.item);
        },
        removeDraft: remove.mutateAsync,
    };
}
