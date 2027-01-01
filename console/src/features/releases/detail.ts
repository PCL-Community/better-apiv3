import { queryOptions } from "@tanstack/react-query";

import { apiFetch } from "@/api/client";
import type { ResultOf, Schema } from "@/api/contract";
import { notFound } from "@/app/navigation";
import { projectKey, queryClient } from "@/app/query-client";
import type { ProjectScope } from "@/features/projects/queries";

import { viewState } from "./model";
import { releaseOptions } from "./settings";

type Detail = ResultOf<"plan">;

function date(value: string | null) {
    return value ? new Date(value) : null;
}

export function planView(row: Schema["ResultPlanCard"]) {
    const stage = row.stage ?? row.state;

    return {
        ...row,
        state: viewState(row.state),
        createdAt: new Date(row.createdAt),
        publishedAt: date(row.publishedAt),
        githubPublishedAt: date(row.githubPublishedAt),
        followUpAt: date(row.followUpAt),
        versionCommit: row.scheduled ? row.commit : null,
        buildNumber: row.attempt,
        operation: row.action === "publish" ? (stage === "signing" ? "prepare" : null) : row.action,
        activating: stage === "activating",
        recovery: row.state === "uncertain",
    };
}

function progress({ plan, detail }: Detail) {
    if (!plan) {
        notFound();
    }

    const jobs: Array<
        Omit<Schema["ResultDestination"], "destination"> & {
            destination: Schema["ResultDestination"]["destination"] | "mirrors";
        }
    > = [...detail.destinations];
    if (plan.mirrors && detail.mirrorState) {
        jobs.push({
            destination: "mirrors",
            arch: null,
            state: detail.mirrorState,
            error: null,
            publicationId: null,
            withdrawn: false,
        });
    }

    return {
        plan: planView(plan),
        notes: detail.notes,
        assets: detail.assets,
        jobs,
        history: detail.history.map((e) => ({
            ...e,
            state: viewState(e.state),
            recordedAt: new Date(e.recordedAt),
        })),
    };
}

export type Progress = ReturnType<typeof progress>;

export function publicationFiles(
    assets: Progress["assets"],
    organization: string,
    project: string,
) {
    return assets.map((file) => ({
        ...file,
        objectKey: file.download
            ? `v3/${organization}/${project}/objects/${file.sha256}/${encodeURIComponent(file.name)}`
            : null,
    }));
}

export function releaseDetail(scope: ProjectScope, id: string) {
    return queryOptions({
        queryKey: [...projectKey(scope), "plans", "detail", id],
        queryFn: ({ signal }) =>
            apiFetch<Detail>(`/control/projects/${scope.projectId}/plans/${id}?progress=true`, {
                signal,
            }),
        select: progress,
        staleTime: 0,
        refetchInterval: ({ state: { data } }) => {
            const plan = data?.plan;
            if (!plan) {
                return false;
            }
            const busy = !["published", "failed", "cancelled"].includes(plan.state);
            const retryBusy =
                plan.state === "failed"
                && plan.retryable
                && queryClient
                    .getQueryData(releaseOptions(scope).queryKey)
                    ?.channels.some((channel) => channel.id === plan.channelId && channel.busy);
            const withdrawing =
                plan.current
                && plan.paused
                && data.detail.destinations.some((job) => !job.withdrawn);
            return busy || retryBusy || plan.followUpAt || withdrawing ? 10_000 : false;
        },
    });
}
