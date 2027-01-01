import type { Payload } from "./contract";
import type { Read } from "./queries";
import { actionSignal, ApiClientError, confirmAction, post } from "@/lib/api";
import { buildProfile } from "./releases";
import type { Settings, Source } from "./release-model";
import { repositoryChanges } from "./changes";

type Repositories = {
    items: { repository: string; repositoryId: number; branch: string }[];
    partial: boolean;
};

export function appName(url: string) {
    return (
        /^https:\/\/github\.com\/apps\/([^/]+)\/installations\/new$/.exec(url)?.[1] ?? "GitHub App"
    );
}

export async function catalog(read: Read, endpoint: string, signal: AbortSignal) {
    const settings = await read<Settings>(`${endpoint}/release-settings`);
    signal.throwIfAborted();

    const profile = buildProfile(settings);

    const result = {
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

    if (!result.apps) {
        return { ...result, options: [], truncated: false, discoveryError: undefined };
    }

    try {
        const { items, partial } = await read<Repositories>(`${endpoint}/repositories`);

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

export type ImportImpact = Awaited<ReturnType<typeof catalog>>["impact"];

export async function importRepository(
    fresh: Read,
    endpoint: string,
    impact: ImportImpact,
    repository: string,
    branch: string,
    github: boolean,
) {
    const signal = actionSignal();
    const { revision, projectRevision, channels } = impact;
    const profile = await post<Source>(
        `${endpoint}/repositories`,
        {
            repository,
            branch,
            github,
        } satisfies Payload<"inspectRepository">,
        signal,
    );

    await confirmAction(
        `${endpoint}/release-settings`,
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

    const saved = buildProfile(await fresh<Settings>(`${endpoint}/release-settings`));

    if (!saved) {
        throw new ApiClientError(409, "BUILD_SOURCE_REQUIRED", "Repository unavailable");
    }

    return saved;
}
