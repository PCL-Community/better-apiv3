import type { Payload } from "./contract";
import type { ProjectDto, ChannelDto, TargetDto } from "./types";
import { useState } from "react";
import { post } from "@/lib/api";
import { organizationOf } from "./accounts";
import { usePageQueries, type ProjectInput, type Read } from "./queries";
import { viewState, type State } from "./release-model";
import { notFound } from "./navigation";

type Statistics = {
    mirrors: Array<{ enabled: boolean; required: boolean }>;
    activeKeys: Array<{
        usage: "sparkle_feed" | "sparkle_archive" | "apt_repo" | "rpm_repo" | "rpm_package";
        scheme: string;
    }>;
    pendingReleases: number;
    releases: Array<
        | {
              id: string;
              createdAt: string;
              version: string;
              versionCode: number;
              channelName: string;
              state: State;
              fileCount: number;
          }
        | { id: string; createdAt: string; version: string; channelName: string }
    >;
    totalReleases: number;
    readyReleases: number;
    verifiedArtifacts: number;
    totalArtifacts: number;
    failedReleases: number;
    announcements: Array<{
        id: string;
        state: "draft" | "published" | "archived";
        title: string | null;
    }>;
    totalAnnouncements: number;
    published: number;
    draftAnnouncements: number;
};

type Distribution = {
    publications: Array<{ format: "rpm" | "apt"; state: string; validUntil: string | null }>;
    packages: Array<{ format: "rpm" | "apt"; total: number }>;
    latestSparklePublication: {
        state: "draft" | "verified" | "awaiting_signature" | "rejected" | "superseded";
        expiresAt: string;
    } | null;
};

export type Usage = {
    announcements: Array<{
        locale: string;
        id: string;
        title: string;
        state: "draft" | "published" | "archived";
    }>;
    drafts: Array<{ id: string; version: string; channel: string; locales: Array<string> }>;
};

type SourceTarget = Omit<
    TargetDto,
    "organizationId" | "projectId" | "createdAt" | "packageFormat"
> & {
    package_format: string;
    created_at: string;
};

type Settings = Omit<ProjectDto, "defaultLocale" | "supportedLocales"> & {
    revision: number;
    default_locale: string;
    locales: string[];
    targets: SourceTarget[];
    channels: Omit<ChannelDto, "organizationId" | "projectId">[];
    assignments: { id: string; name: string; targetIds: string[] }[];
    usage: Usage;
};

type Change = Extract<
    Payload<"changeSettings">["edit"],
    {
        kind: "general" | "locales" | "add_channel" | "rename_channel" | "delete_channel";
    }
>;

function settingsPath(project: string) {
    return `/control/projects/${project}/settings`;
}

export async function loadProject({ account, params, queries }: ProjectInput) {
    const { orgId, projectId } = params;
    const organization = organizationOf(account, orgId);
    const data = await queries.read<Settings>(settingsPath(projectId));
    if (data.organizationId !== orgId) {
        notFound();
    }

    return {
        orgId,
        projectId,
        organization,
        role: organization.role,
        project: summary(data),
        channels: data.channels.map((c) => ({ ...c, organizationId: orgId, projectId })),
        targets: targets(data, orgId, projectId),
        assignments: data.assignments,
        usage: data.usage,
    };
}

function summary(s: Settings): ProjectDto {
    return {
        id: s.id,
        organizationId: s.organizationId,
        slug: s.slug,
        name: s.name,
        visibility: s.visibility,
        features: s.features,
        defaultLocale: s.default_locale,
        supportedLocales: s.locales,
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
    };
}

export function useUpdateProject(projectId: string) {
    const queries = usePageQueries();
    const path = settingsPath(projectId);
    const [revision, setRevision] = useState(() => queries.current<Settings>(path)?.revision);

    return async (edit: Change) => {
        queries.signal.throwIfAborted();
        if (revision === undefined) {
            throw new Error("Missing project revision");
        }

        const result = await post<{ settings: Settings }>(path, { revision, edit });
        queries.set(path, result.settings);
        setRevision(result.settings.revision);
        return summary(result.settings);
    };
}

export async function listOrganizationProjects(org: string, read: Read) {
    const { projects } = await read<{ projects: ProjectDto[] }>(`/control/organizations/${org}`);

    return projects;
}

function targets(data: Settings, organizationId: string, projectId: string): TargetDto[] {
    return data.targets.map((t) => ({
        id: t.id,
        organizationId,
        projectId,
        platform: t.platform,
        arch: t.arch,
        packageFormat: t.package_format,
        delivery: t.delivery,
        label: t.label,
        createdAt: t.created_at,
    }));
}

export async function projectOverview(read: Read, org: string, project: string) {
    const info = await read<Statistics & Distribution & { organization_id: string }>(
        `/control/projects/${project}`,
    );

    if (info.organization_id !== org) {
        notFound();
    }

    return {
        ...info,
        releases: info.releases.map((item) =>
            "state" in item ? { ...item, state: viewState(item.state) } : item,
        ),
    };
}
