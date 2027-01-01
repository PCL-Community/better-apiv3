import { post } from "@/lib/api";
import type { PageQueries, Read } from "./queries";
import type { Payload, ResultOf, Schema } from "./contract";
import type { AnnouncementDetailDto, AnnouncementDto } from "./types";

type Page = {
    items: Array<Omit<AnnouncementDto, "updatedAt"> & { updated_at: string }>;
    next_cursor: string | null;
};

type Item = ResultOf<"announcement">;

function detail(organizationId: string, projectId: string, item: Item): AnnouncementDetailDto {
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

export async function listProjectAnnouncements(read: Read, projectId: string) {
    const items: AnnouncementDto[] = [];
    let cursor: string | null = null;
    const base = `/control/projects/${projectId}/announcements`;

    do {
        const page: Page = await read(`${base}${cursor ? `?cursor=${cursor}` : ""}`);

        for (const row of page.items) {
            items.push({ ...row, updatedAt: row.updated_at });
        }

        cursor = page.next_cursor;
    } while (cursor);

    return items;
}

export async function getProjectAnnouncement(read: Read, org: string, project: string, id: string) {
    const item = await read<Item>(`/control/projects/${project}/announcements/${id}`);

    return detail(org, project, item);
}

export function createDraft(project: string) {
    return post<{ id: string }>(`/control/projects/${project}/content`, {
        kind: "create_announcement",
        settings: {},
    } satisfies Payload<"changeContent">);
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

export async function updateAnnouncement(
    queries: PageQueries,
    current: AnnouncementDetailDto,
    update: Update,
) {
    const { organizationId, projectId, id } = current;
    const { item } = await post<{ item: Item }>(`/control/projects/${projectId}/content`, {
        ...update,
        id,
    } satisfies Payload<"changeContent">);

    queries.set(`/control/projects/${projectId}/announcements/${id}`, item);
    return detail(organizationId, projectId, item);
}

export function deleteDraft({ projectId, id, rowVersion }: AnnouncementDetailDto) {
    return post(`/control/projects/${projectId}/content`, {
        kind: "delete_draft",
        id,
        revision: rowVersion,
    } satisfies Payload<"changeContent">);
}
