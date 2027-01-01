import { queryOptions, useMutation } from "@tanstack/react-query";

import { apiFetch, post } from "@/api/client";
import type { Payload, ResultOf } from "@/api/contract";
import { invalidateProject, projectKey, refreshAfterWrite } from "@/app/query-client";
import { actionSignal } from "@/app/session-events";
import { useProjectScope, type ProjectScope } from "@/features/projects/queries";
import { repositoryChanges } from "@/features/releases/changes";
import type { Settings, Source } from "@/features/releases/model";
import { buildProfile } from "@/features/releases/settings";
import { confirmAction } from "@/features/security/confirmation";

export function appName(url: string) {
    return (
        /^https:\/\/github\.com\/apps\/([^/]+)\/installations\/new$/.exec(url)?.[1] ?? "GitHub App"
    );
}

function endpoint(scope: ProjectScope) {
    return `/control/projects/${scope.projectId}`;
}

export function importSettings(settings: Settings) {
    const profile = buildProfile(settings);

    return {
        profile,
        apps: settings.install
            ? { build: settings.install.build, release: settings.install.release ?? undefined }
            : null,
        impact: {
            previous: settings.source,
            revision: settings.sourceRevision,
            projectRevision: settings.revision,
            channels: settings.channels.filter((c) => c.policy?.enabled).map((c) => c.name),
        },
    };
}

export function availableRepositories(scope: ProjectScope) {
    return queryOptions({
        queryKey: [...projectKey(scope), "repositories", "catalog"],
        queryFn: ({ signal }) =>
            apiFetch<ResultOf<"repositories">>(`${endpoint(scope)}/repositories`, { signal }),
        select: ({ items, partial }) => ({
            options: items.map((r) => ({ ...r, defaultBranch: r.branch })),
            truncated: partial,
        }),
        staleTime: 0,
        refetchOnMount: "always",
        gcTime: 0,
    });
}

export function repositoryBranches(scope: ProjectScope, repository: string) {
    return queryOptions({
        queryKey: [...projectKey(scope), "repositories", "branches", repository],
        queryFn: async ({ signal }) => {
            const { items } = await post<ResultOf<"protectedBranches">>(
                `${endpoint(scope)}/protected-branches`,
                { repository } satisfies Payload<"protectedBranches">,
                signal,
            );
            return { branches: items, truncated: items.length >= 100 };
        },
        staleTime: 0,
        refetchOnMount: "always",
        gcTime: 0,
    });
}

export type ImportImpact = ReturnType<typeof importSettings>["impact"];

export function useImportRepository(impact: ImportImpact) {
    const scope = useProjectScope();
    return useMutation({
        mutationFn: async ({ repository, branch, github }: Payload<"inspectRepository">) => {
            const signal = actionSignal();
            const { revision, projectRevision, channels } = impact;
            const profile = await post<Source>(
                `${endpoint(scope)}/repositories`,
                {
                    repository,
                    branch,
                    github,
                } satisfies Payload<"inspectRepository">,
                signal,
            );

            await confirmAction<"editReleaseSettings">(
                `${endpoint(scope)}/release-settings`,
                {
                    edit: { kind: "bind", revision, projectRevision, profile },
                } satisfies Payload<"editReleaseSettings">,
                {
                    action: "repository",
                    labels: [profile.repository, profile.commit],
                    changes: repositoryChanges(impact.previous, profile, channels),
                },
                signal,
            );
        },
        onSettled: refreshAfterWrite(() =>
            invalidateProject(
                scope,
                "release-settings",
                "summary",
                "targets",
                "channels",
                "repositories",
                "overview",
                "plans",
            ),
        ),
    });
}
