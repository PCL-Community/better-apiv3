import type { Payload } from "./contract";
import { ApiClientError, apiFetch, confirmAction, post } from "@/lib/api";
import { buildProfile } from "./releases";
import type { Settings, Source } from "./release-model";

type Repositories = {
    items: { repository: string; repositoryId: number; branch: string }[];
    partial: boolean;
};

export function appName(url: string) {
    return (
        /^https:\/\/github\.com\/apps\/([^/]+)\/installations\/new$/.exec(url)?.[1] ?? "GitHub App"
    );
}

export async function catalog(endpoint: string, signal: AbortSignal) {
    const settings = await apiFetch<Settings>(`${endpoint}/release-settings`, { signal });
    const profile = buildProfile(settings);

    const result = {
        profile,
        apps: settings.install
            ? { build: settings.install.build, release: settings.install.release ?? undefined }
            : null,
        sourceRevision: settings.sourceRevision,
    };

    if (!result.apps) {
        return { ...result, options: [], truncated: false, discoveryError: undefined };
    }

    try {
        const { items, partial } = await apiFetch<Repositories>(`${endpoint}/repositories`, {
            signal,
        });

        return {
            ...result,
            options: items.map((r) => ({ ...r, defaultBranch: r.branch })),
            truncated: partial,
            discoveryError: undefined,
        };
    } catch (error) {
        if (!(error instanceof ApiClientError) || signal.aborted) {
            throw error;
        }

        return { ...result, options: [], truncated: false, discoveryError: error.code };
    }
}

export async function branches(endpoint: string, repository: string, signal: AbortSignal) {
    const { items } = await post<{ items: string[] }>(
        `${endpoint}/protected-branches`,
        { repository } satisfies Payload<"protectedBranches">,
        signal,
    );

    return { branches: items, truncated: items.length >= 100 };
}

export async function importRepository(
    endpoint: string,
    revision: number,
    repository: string,
    branch: string,
    github: boolean,
) {
    const profile = await post<Source>(`${endpoint}/repositories`, {
        repository,
        branch,
        github,
    } satisfies Payload<"inspectRepository">);

    await confirmAction(
        `${endpoint}/release-settings`,
        {
            edit: { kind: "bind", revision, profile },
        } satisfies Payload<"editReleaseSettings">,
        {
            action: "repository",
            labels: [profile.repository, profile.commit],
            changes: [
                { field: "branch", after: profile.branch },
                { field: "workflow", after: profile.descriptor.build.workflow },
            ],
        },
    );

    const saved = buildProfile(await apiFetch<Settings>(`${endpoint}/release-settings`));

    if (!saved) {
        throw new ApiClientError(409, "BUILD_SOURCE_REQUIRED", "Repository unavailable");
    }

    return saved;
}
