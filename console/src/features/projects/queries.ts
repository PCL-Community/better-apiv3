import { queryOptions, useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useParams, useRouteContext } from "@tanstack/react-router";
import { useState } from "react";

import { apiFetch, post } from "@/api/client";
import type { Payload, ResultOf } from "@/api/contract";
import { notFound } from "@/app/navigation";
import { orgKey, projectKey } from "@/app/query-client";
import { actionSignal } from "@/app/session-events";
import { viewState } from "@/features/releases/model";

export type ProjectDto = ResultOf<"projectSummary">;
export type ChannelDto = ResultOf<"projectChannels">[number];
export type TargetDto = ResultOf<"projectTargets">["targets"][number];

type Change = Extract<
    Payload<"changeSettings">["edit"],
    {
        kind: "general" | "locales" | "add_channel" | "rename_channel" | "delete_channel";
    }
>;

export type ProjectScope = { orgId: string; projectId: string };

const projectRoute = "/admin/_shell/organizations/$orgId/projects/$projectId";

export function useProjectScope() {
    return useParams({ from: projectRoute });
}

export function projectSummary(scope: ProjectScope) {
    return queryOptions({
        queryKey: [...projectKey(scope), "summary"],
        queryFn: async ({ signal }) => {
            const data = await apiFetch<ResultOf<"projectSummary">>(
                `/control/projects/${scope.projectId}/summary`,
                { signal },
            );
            if (data.organizationId !== scope.orgId || data.id !== scope.projectId) {
                notFound();
            }
            return data;
        },
        staleTime: 45_000,
    });
}

export function projectChannels(scope: ProjectScope) {
    return queryOptions({
        queryKey: [...projectKey(scope), "channels"],
        queryFn: ({ signal }) =>
            apiFetch<ResultOf<"projectChannels">>(`/control/projects/${scope.projectId}/channels`, {
                signal,
            }),
        staleTime: 30_000,
    });
}

export function projectTargets(scope: ProjectScope) {
    return queryOptions({
        queryKey: [...projectKey(scope), "targets"],
        queryFn: ({ signal }) =>
            apiFetch<ResultOf<"projectTargets">>(`/control/projects/${scope.projectId}/targets`, {
                signal,
            }),
        staleTime: 30_000,
    });
}

export function useLocaleUsage(locale: string) {
    const { orgId, projectId } = useParams({ strict: false });
    return useInfiniteQuery({
        enabled: !!locale && !!orgId && !!projectId,
        queryKey: ["organizations", orgId, "projects", projectId, "locale-usage", locale],
        initialPageParam: 0,
        staleTime: 0,
        gcTime: 0,
        refetchOnMount: true,
        queryFn: ({ pageParam, signal }) => {
            const params = new URLSearchParams({ locale, offset: String(pageParam) });
            return apiFetch<ResultOf<"localeUsage">>(
                `/control/projects/${projectId}/settings/locale-usage?${params}`,
                { signal },
            );
        },
        getNextPageParam: (page, _, offset) => {
            const next = offset + Math.max(page.announcements.length, page.drafts.length);
            return next > offset && next < Math.max(page.announcementCount, page.draftCount)
                ? next
                : undefined;
        },
    });
}

export function useUpdateProject() {
    const scope = useProjectScope();
    const { orgId, projectId } = scope;
    const { project } = useRouteContext({ from: projectRoute });
    const client = useQueryClient();
    const summary = projectSummary(scope);
    const [revision, setRevision] = useState(project.revision);

    const mutation = useMutation({
        mutationFn: async (edit: Change) => {
            const signal = actionSignal();

            const response = await post<ResultOf<"changeSettings">>(
                `/control/projects/${projectId}/settings`,
                { revision, edit } satisfies Payload<"changeSettings">,
            );
            if (!signal.aborted) {
                client.setQueryData(summary.queryKey, response.project);
                setRevision(response.revision);
            }

            signal.throwIfAborted();
            return response.project;
        },
        onSettled: async (result) => {
            const keys = [
                "channels",
                "targets",
                "overview",
                "release-settings",
                "locale-usage",
                "announcements",
                "drafts",
                "plans",
                "distribution",
            ];
            if (!result) {
                keys.push("summary");
            }
            await Promise.all([
                client.invalidateQueries({ queryKey: [...orgKey(orgId), "overview"] }),
                ...keys.map((key) =>
                    client.invalidateQueries({ queryKey: [...projectKey(scope), key] }),
                ),
            ]);
        },
    });
    return mutation.mutateAsync;
}

export function projectOverview(scope: ProjectScope) {
    return queryOptions({
        queryKey: [...projectKey(scope), "overview"],
        queryFn: async ({ signal }) => {
            const info = await apiFetch<ResultOf<"project">>(
                `/control/projects/${scope.projectId}`,
                { signal },
            );
            if (info.organization_id !== scope.orgId) {
                notFound();
            }
            return info;
        },
        select: overviewView,
        staleTime: 5000,
    });
}

function overviewView(info: ResultOf<"project">) {
    return {
        ...info,
        releases: info.releases.map((item) =>
            "state" in item ? { ...item, state: viewState(item.state) } : item,
        ),
    };
}

export type Overview = ReturnType<typeof overviewView>;
