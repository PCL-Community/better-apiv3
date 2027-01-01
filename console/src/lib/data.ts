import { queryOptions } from "@tanstack/react-query";
import { apiFetch } from "./api";
import type { ResultOf } from "./contract";

export const securityQuery = queryOptions({
    queryKey: ["security"],
    queryFn: () => apiFetch<ResultOf<"security">>("/control/security"),
});

export const accountQuery = queryOptions({
    queryKey: ["account"],
    queryFn: () => apiFetch<ResultOf<"account">>("/control/me"),
    staleTime: 30_000,
    retry: false,
});

export function organizationQuery(id: string) {
    return queryOptions({
        queryKey: ["organization", id],
        queryFn: async () => {
            const data = await apiFetch<ResultOf<"organization">>(`/control/organizations/${id}`);
            return data as unknown as OrganizationResponse;
        },
    });
}

export function accessQuery(id: string) {
    return queryOptions({
        queryKey: ["access", id],
        queryFn: () => apiFetch<ResultOf<"access">>(`/control/organizations/${id}/access`),
    });
}

export function auditQuery(
    id: string,
    filters: { action?: string; targetType?: string; cursor?: number | null },
) {
    const params = new URLSearchParams({ limit: "50" });
    if (filters.action) {
        params.set("action", filters.action);
    }
    if (filters.targetType) {
        params.set("targetType", filters.targetType);
    }
    if (filters.cursor) {
        params.set("cursor", String(filters.cursor));
    }
    return queryOptions({
        queryKey: [
            "audit",
            id,
            filters.action ?? "",
            filters.targetType ?? "",
            filters.cursor ?? null,
        ],
        queryFn: () =>
            apiFetch<ResultOf<"auditLog">>(
                `/control/organizations/${id}/audit?${params.toString()}`,
            ),
    });
}

export type OrganizationResponse = {
    id: string;
    name: string;
    slug: string;
    role: Role;
    policy_version: number;
    projects: ProjectSummary[];
};

export type Role = "viewer" | "editor" | "maintainer" | "owner";

export type ProjectSummary = {
    id: string;
    organizationId: string;
    name: string;
    slug: string;
    visibility: string;
    defaultLocale: string;
    supportedLocales: string[];
    features: unknown;
    createdAt: string;
    updatedAt: string;
};

export type ProjectSettings = {
    id: string;
    organizationId: string;
    name: string;
    slug: string;
    default_locale?: string;
    locales?: string[];
    revision?: number;
    usage?: {
        announcements?: Array<{
            locale: string;
            id: string;
            title: string;
            state: string;
        }>;
        drafts?: Array<{
            id: string;
            version: string;
            channel: string;
            locales: string[];
        }>;
    };
    channels?: Array<{ id: string; name: string; slug: string }>;
    targets?: Array<{
        id: string;
        platform: string;
        arch: string;
        package_format?: string;
        packageFormat?: string;
    }>;
};

export type ReleasePlanRow = {
    id: string;
    channelId: string;
    channelName: string;
    version: string;
    versionCode?: number;
    state: string;
    commit?: string;
    fileCount?: number;
    createdAt: string;
    paused?: boolean;
    current?: boolean;
};

export type ReleaseDraftRow = {
    id: string;
    revision?: number;
    channelId: string;
    channelName?: string;
    version: string;
    versionCode?: number | null;
    locales?: string[];
    translations?: Record<string, string>;
    createdAt: string;
    updatedAt?: string;
};

export function plansQuery(id: string) {
    return queryOptions({
        queryKey: ["plans", id],
        queryFn: () =>
            apiFetch<{
                plans?: ReleasePlanRow[];
                drafts?: ReleaseDraftRow[];
                next?: string | null;
            }>(`/control/projects/${id}/plans`),
    });
}

export type ReleaseSettings = {
    source?: unknown;
    heads?: Array<{
        channelId: string;
        releaseId: string;
        paused: boolean;
        version: string;
        publishedAt: string | null;
    }>;
    channels?: Array<{
        id: string;
        name: string;
        slug: string;
        policy: { enabled: boolean; schedule?: unknown } | null;
    }>;
};

export type LobbyHealth = {
    status?: string;
    services?: Array<{
        slug: string;
        name: string;
        critical: boolean;
        status: string;
    }>;
};

export type ProjectOverview = {
    organization_id: string;
    totalReleases: number;
    readyReleases: number;
    pendingReleases: number;
    failedReleases: number;
    totalArtifacts: number;
    verifiedArtifacts: number;
    totalAnnouncements: number;
    published: number;
    draftAnnouncements: number;
    releases: Array<{
        id: string;
        createdAt: string;
        version: string;
        channelName: string;
        state?: string;
        fileCount?: number;
    }>;
    announcements: Array<{
        id: string;
        state: string;
        title: string | null;
    }>;
    mirrors: Array<{ enabled: boolean; required: boolean }>;
    activeKeys?: Array<{ usage: string; scheme: string }>;
};

export type AnnouncementListItem = {
    id: string;
    state: "draft" | "published" | "archived";
    revision: number;
    pinned: boolean;
    published_at: string | null;
    title: string | null;
    updated_at: string;
    translated: number;
    translations: Array<{ locale: string; title: string }>;
};

export type AnnouncementTranslation = {
    locale: string;
    title: string;
    bodyMarkdown: string;
    actions: Array<{ label: string; url: string }>;
    sourceVersion: number;
    reviewedAt: string | null;
    stale: boolean;
};

export type AnnouncementDetail = {
    id: string;
    state: "draft" | "published" | "archived";
    startsAt: string | null;
    endsAt: string | null;
    publishedAt: string | null;
    pinned: boolean;
    scopeChannels: string[];
    scopePlatforms: string[];
    scopePackages: string[];
    rowVersion: number;
    sourceVersion: number;
    translations: AnnouncementTranslation[];
};

export function mapAnnouncement(item: ResultOf<"announcement">): AnnouncementDetail {
    const { schedule, version } = item;
    return {
        id: version.id,
        state: item.state,
        startsAt: schedule.starts_at,
        endsAt: schedule.ends_at,
        publishedAt: item.published_at,
        pinned: schedule.pinned,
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

export function announcementsQuery(projectId: string) {
    return queryOptions({
        queryKey: ["announcements", projectId],
        queryFn: async () => {
            const items: AnnouncementListItem[] = [];
            let cursor: string | null = null;
            const base = `/control/projects/${projectId}/announcements`;
            do {
                const page: {
                    items: AnnouncementListItem[];
                    next_cursor: string | null;
                } = await apiFetch<{
                    items: AnnouncementListItem[];
                    next_cursor: string | null;
                }>(`${base}${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`);
                items.push(...page.items);
                cursor = page.next_cursor;
            } while (cursor);
            return items;
        },
    });
}

export function announcementQuery(projectId: string, itemId: string) {
    return queryOptions({
        queryKey: ["announcement", projectId, itemId],
        queryFn: async () => {
            const item = await apiFetch<ResultOf<"announcement">>(
                `/control/projects/${projectId}/announcements/${itemId}`,
            );
            return mapAnnouncement(item);
        },
    });
}

export function projectSettingsQuery(id: string) {
    return queryOptions({
        queryKey: ["project-settings", id],
        queryFn: () => apiFetch<ProjectSettings>(`/control/projects/${id}/settings`),
    });
}

export function releaseSettingsQuery(id: string) {
    return queryOptions({
        queryKey: ["release-settings", id],
        queryFn: () => apiFetch<ReleaseSettings>(`/control/projects/${id}/release-settings`),
    });
}

export function lobbyQuery(id: string) {
    return queryOptions({
        queryKey: ["lobby", id],
        queryFn: () => apiFetch<{ health?: LobbyHealth }>(`/control/projects/${id}/lobby`),
    });
}

export function projectOverviewQuery(id: string) {
    return queryOptions({
        queryKey: ["project-overview", id],
        queryFn: () => apiFetch<ProjectOverview>(`/control/projects/${id}`),
    });
}
