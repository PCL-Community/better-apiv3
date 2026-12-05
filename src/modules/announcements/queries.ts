import type { Database } from "@/infrastructure/db";
import { announcements, announcementTranslations } from "@/infrastructure/db/schema";
import { and, desc, eq, inArray, lt, or, sql } from "drizzle-orm";

export type AnnouncementCursor = {
    pinned: boolean;
    publishedAt: string;
    id: string;
};

export type PublicAnnouncementFilters = {
    channel?: string;
    platform?: string;
    package?: string;
};

export async function listAdminAnnouncements(db: Database, projectId: string) {
    const rows = await db
        .select()
        .from(announcements)
        .where(eq(announcements.projectId, projectId))
        .orderBy(desc(announcements.createdAt), desc(announcements.id));

    const translations = rows.length
        ? await db
            .select()
            .from(announcementTranslations)
            .where(
                inArray(
                    announcementTranslations.announcementId,
                    rows.map((row) => row.id),
                ),
            )
            .orderBy(announcementTranslations.locale)
        : [];

    return rows.map((announcement) => (
        {
            announcement,
            translations: translations.filter(
                (translation) => translation.announcementId === announcement.id,
            ),
        }
    ));
}

export async function getAdminAnnouncement(
    db: Database,
    projectId: string,
    announcementId: string,
) {
    const [announcement] = await db
        .select()
        .from(announcements)
        .where(and(eq(announcements.projectId, projectId), eq(announcements.id, announcementId)))
        .limit(1);

    if (!announcement) {
        return null;
    }

    const translations = await db
        .select()
        .from(announcementTranslations)
        .where(eq(announcementTranslations.announcementId, announcementId))
        .orderBy(announcementTranslations.locale);

    return { announcement, translations };
}

export async function listPublicAnnouncements(
    db: Database,
    projectId: string,
    filters: PublicAnnouncementFilters,
    cursor: AnnouncementCursor | null,
    limit: number,
) {
    const now = new Date();

    const conditions = [
        eq(announcements.projectId, projectId),
        eq(announcements.state, "published"),
        sql`(${announcements.startsAt} IS NULL OR ${announcements.startsAt} <= ${now})`,
        sql`(${announcements.endsAt} IS NULL OR ${announcements.endsAt} > ${now})`,
    ];

    if (filters.channel) {
        conditions.push(
            sql`(cardinality (${announcements.scopeChannels}) = 0 OR ${filters.channel} = ANY (${announcements.scopeChannels}))`,
        );
    }
    if (filters.platform) {
        conditions.push(
            sql`(cardinality (${announcements.scopePlatforms}) = 0 OR ${filters.platform} = ANY (${announcements.scopePlatforms}))`,
        );
    }
    if (filters.package) {
        conditions.push(
            sql`(cardinality (${announcements.scopePackages}) = 0 OR ${filters.package} = ANY (${announcements.scopePackages}))`,
        );
    }

    if (cursor) {
        const cursorDate = new Date(cursor.publishedAt);
        conditions.push(
            or(
                lt(announcements.pinned, cursor.pinned),
                and(
                    eq(announcements.pinned, cursor.pinned),
                    lt(announcements.publishedAt, cursorDate),
                ),
                and(
                    eq(announcements.pinned, cursor.pinned),
                    eq(announcements.publishedAt, cursorDate),
                    lt(announcements.id, cursor.id),
                ),
            )!,
        );
    }

    const rows = await db
        .select()
        .from(announcements)
        .where(and(...conditions))
        .orderBy(
            desc(announcements.pinned),
            desc(announcements.publishedAt),
            desc(announcements.id),
        )
        .limit(limit + 1);

    const hasMore = rows.length > limit;
    const page = hasMore
        ? rows.slice(0, limit)
        : rows;

    const translations = page.length
        ? await db
            .select()
            .from(announcementTranslations)
            .where(
                inArray(
                    announcementTranslations.announcementId,
                    page.map((row) => row.id),
                ),
            )
            .orderBy(announcementTranslations.locale)
        : [];

    return {
        rows: page.map((announcement) => (
            {
                announcement,
                translations: translations.filter(
                    (translation) => translation.announcementId === announcement.id,
                ),
            }
        )),
        hasMore,
    };
}

export async function getPublicAnnouncement(
    db: Database,
    projectId: string,
    announcementId: string,
) {
    const now = new Date();
    const [announcement] = await db
        .select()
        .from(announcements)
        .where(
            and(
                eq(announcements.projectId, projectId),
                eq(announcements.id, announcementId),
                eq(announcements.state, "published"),
                sql`(${announcements.startsAt} IS NULL OR ${announcements.startsAt} <= ${now})`,
                sql`(${announcements.endsAt} IS NULL OR ${announcements.endsAt} > ${now})`,
            ),
        )
        .limit(1);

    if (!announcement) {
        return null;
    }

    const translations = await db
        .select()
        .from(announcementTranslations)
        .where(eq(announcementTranslations.announcementId, announcementId))
        .orderBy(announcementTranslations.locale);

    return { announcement, translations };
}

export async function getNextAnnouncementVisibilityChange(
    db: Database,
    projectId: string,
    now = new Date(),
): Promise<Date | null> {
    const result = await db.execute(sql`
        SELECT LEAST(
            MIN(CASE WHEN ${announcements.startsAt} > ${now} THEN ${announcements.startsAt} END),
            MIN(CASE WHEN ${announcements.endsAt} > ${now} THEN ${announcements.endsAt} END)
        ) AS next_change_at
        FROM ${announcements}
        WHERE ${announcements.projectId} = ${projectId}
          AND ${announcements.state} = 'published'
          AND (${announcements.startsAt} > ${now} OR ${announcements.endsAt} > ${now})
    `);
    const raw = (
        result.rows[0] as { next_change_at?: Date | string | null } | undefined
    )
        ?.next_change_at;
    if (!raw) {
        return null;
    }
    return raw instanceof Date
        ? raw
        : new Date(raw);
}

export function computeAnnouncementCacheMaxAge(
    nextChangeAt: Date | null,
    now = new Date(),
    defaultMaxAge = 60,
): number {
    if (!nextChangeAt) {
        return defaultMaxAge;
    }
    const remainingSeconds = Math.floor((
                                            nextChangeAt.getTime() - now.getTime()
                                        ) / 1000);
    if (remainingSeconds <= 0) {
        return 1;
    }
    return Math.max(1, Math.min(defaultMaxAge, remainingSeconds));
}
