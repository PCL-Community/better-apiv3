import {
    getNamespaceVersion,
    getOrLoadCached,
    invalidateProjectAnnouncementsCache,
} from "@/infrastructure/cache/public-cache";
import { getDb } from "@/infrastructure/db";
import {
    type AnnouncementAction,
    announcements,
    announcementTranslations,
    channels,
} from "@/infrastructure/db/schema";
import { ApiError } from "@/infrastructure/http/errors";
import {
    normalizeLocale,
    SUPPORTED_LOCALE_CODES,
    type SupportedLocale,
} from "@/infrastructure/i18n/locales";
import { negotiateLocale, selectTranslationLocale } from "@/infrastructure/i18n/negotiate";
import { getMetrics } from "@/infrastructure/metrics";
import { decodeCursor, encodeCursor } from "@/lib/cursor";
import { recordAudit } from "@/modules/audit/service";
import { getProjectBySlugs } from "@/modules/projects/queries";
import { requireProjectRole } from "@/modules/projects/service";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";

import {
    type AnnouncementCursor,
    computeAnnouncementCacheMaxAge,
    getAdminAnnouncement,
    getNextAnnouncementVisibilityChange,
    getPublicAnnouncement,
    listAdminAnnouncements,
    listPublicAnnouncements,
} from "./queries";
import type {
    AnnouncementDetailDto,
    AnnouncementDto,
    AnnouncementTranslationDto,
    CreateAnnouncementInput,
    PublicAnnouncementDto,
    UpdateAnnouncementInput,
    UpsertTranslationInput,
} from "./schemas";

const cursorSchema = z.object({
    pinned: z.boolean(),
    publishedAt: z.iso.datetime(),
    id: z.uuid(),
});

function iso(value: Date | null): string | null {
    return value
        ? value.toISOString()
        : null;
}

function assertRowVersion(actual: number, expected: number): void {
    if (actual !== expected) {
        throw ApiError.conflict("ROW_VERSION_CONFLICT", "公告已被修改，请刷新后重试");
    }
}

function toTranslationSummary(
    translation: typeof announcementTranslations.$inferSelect,
    sourceVersion: number,
) {
    return {
        locale: translation.locale,
        title: translation.title,
        sourceVersion: translation.sourceVersion,
        reviewedAt: iso(translation.reviewedAt),
        stale: translation.sourceVersion < sourceVersion,
    };
}

function toTranslationDetail(
    translation: typeof announcementTranslations.$inferSelect,
    sourceVersion: number,
) {
    return {
        locale: translation.locale,
        title: translation.title,
        bodyMarkdown: translation.bodyMarkdown,
        actions: translation.actions,
        sourceVersion: translation.sourceVersion,
        reviewedAt: iso(translation.reviewedAt),
        stale: translation.sourceVersion < sourceVersion,
        createdAt: translation.createdAt.toISOString(),
        updatedAt: translation.updatedAt.toISOString(),
    };
}

function toAnnouncementDto(input: {
    announcement: typeof announcements.$inferSelect;
    translations: Array<typeof announcementTranslations.$inferSelect>;
}): AnnouncementDto {
    const { announcement, translations } = input;
    return {
        id: announcement.id,
        organizationId: announcement.organizationId,
        projectId: announcement.projectId,
        state: announcement.state,
        startsAt: iso(announcement.startsAt),
        endsAt: iso(announcement.endsAt),
        publishedAt: iso(announcement.publishedAt),
        pinned: announcement.pinned,
        scopeChannels: announcement.scopeChannels,
        scopePlatforms: announcement.scopePlatforms,
        scopePackages: announcement.scopePackages,
        sourceVersion: announcement.sourceVersion,
        rowVersion: announcement.rowVersion,
        translations: translations.map((translation) =>
            toTranslationSummary(translation, announcement.sourceVersion),
        ),
        createdAt: announcement.createdAt.toISOString(),
        updatedAt: announcement.updatedAt.toISOString(),
    };
}

function toAnnouncementDetailDto(input: {
    announcement: typeof announcements.$inferSelect;
    translations: Array<typeof announcementTranslations.$inferSelect>;
}): AnnouncementDetailDto {
    return {
        ...toAnnouncementDto(input),
        translations: input.translations.map((translation) =>
            toTranslationDetail(translation, input.announcement.sourceVersion),
        ),
    };
}

function toPublicAnnouncementDto(input: {
    announcement: typeof announcements.$inferSelect;
    translations: Array<typeof announcementTranslations.$inferSelect>;
    requestedLocale: string;
    projectDefaultLocale: string;
}): PublicAnnouncementDto | null {
    const availableLocales = SUPPORTED_LOCALE_CODES.filter((locale) =>
        input.translations.some((translation) => translation.locale === locale),
    );
    const selected = selectTranslationLocale({
        requestedLocale: input.requestedLocale,
        availableLocales,
        projectDefaultLocale: input.projectDefaultLocale,
    });
    if (!selected) {
        return null;
    }

    const translation = input.translations.find((item) => item.locale === selected.locale);
    if (!translation) {
        return null;
    }

    return {
        id: input.announcement.id,
        title: translation.title,
        bodyMarkdown: translation.bodyMarkdown,
        actions: translation.actions,
        locale: selected.locale,
        fallbackUsed: selected.fallbackUsed,
        availableLocales,
        publishedAt: (
            input.announcement.publishedAt ?? input.announcement.createdAt
        ).toISOString(),
        pinned: input.announcement.pinned,
    };
}

function parseDate(value: string | null | undefined): Date | null | undefined {
    if (value === undefined) {
        return undefined;
    }
    return value === null
        ? null
        : new Date(value);
}

async function assertKnownChannels(
    db: ReturnType<typeof getDb>,
    projectId: string,
    scopeChannels: string[] | undefined,
): Promise<void> {
    if (!scopeChannels || scopeChannels.length === 0) {
        return;
    }
    const known = await db
        .select({ slug: channels.slug })
        .from(channels)
        .where(and(eq(channels.projectId, projectId), inArray(channels.slug, scopeChannels)));
    const knownSlugs = new Set(known.map((channel) => channel.slug));
    const unknown = scopeChannels.filter((slug) => !knownSlugs.has(slug));
    if (unknown.length > 0) {
        throw ApiError.badRequest(
            "INVALID_CHANNEL_SCOPE",
            `频道不存在：${unknown.join(", ")}`,
        );
    }
}

function validateTimeWindow(startsAt: Date | null, endsAt: Date | null): void {
    if (startsAt && endsAt && endsAt <= startsAt) {
        throw ApiError.badRequest("INVALID_TIME_WINDOW", "结束时间必须晚于开始时间");
    }
}

export async function listProjectAnnouncements(
    userId: string,
    organizationId: string,
    projectId: string,
): Promise<AnnouncementDto[]> {
    await requireProjectRole(userId, organizationId, projectId, "viewer");
    const rows = await listAdminAnnouncements(getDb(), projectId);
    return rows.map(toAnnouncementDto);
}

export async function getProjectAnnouncement(
    userId: string,
    organizationId: string,
    projectId: string,
    announcementId: string,
): Promise<AnnouncementDetailDto> {
    await requireProjectRole(userId, organizationId, projectId, "viewer");
    const row = await getAdminAnnouncement(getDb(), projectId, announcementId);
    if (!row) {
        throw ApiError.notFound("ANNOUNCEMENT_NOT_FOUND", "公告不存在");
    }
    return toAnnouncementDetailDto(row);
}

export async function createProjectAnnouncement(
    userId: string,
    organizationId: string,
    projectId: string,
    input: CreateAnnouncementInput,
    requestId: string | null,
): Promise<AnnouncementDetailDto> {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "editor", db);
    await assertKnownChannels(db, projectId, input.scopeChannels);

    const startsAt = parseDate(input.startsAt) ?? null;
    const endsAt = parseDate(input.endsAt) ?? null;
    validateTimeWindow(startsAt, endsAt);

    const created = await db.transaction(async (tx) => {
        const [announcement] = await tx
            .insert(announcements)
            .values({
                organizationId,
                projectId,
                startsAt,
                endsAt,
                pinned: input.pinned ?? false,
                scopeChannels: input.scopeChannels ?? [],
                scopePlatforms: input.scopePlatforms ?? [],
                scopePackages: input.scopePackages ?? [],
                createdBy: userId,
            })
            .returning();

        if (!announcement) {
            throw new Error("Failed to create announcement");
        }

        await recordAudit(tx, {
            organizationId,
            actorUserId: userId,
            action: "announcement.created",
            targetType: "announcement",
            targetId: announcement.id,
            metadata: { projectId },
            requestId,
        });

        return announcement;
    });

    await invalidateProjectAnnouncementsCache(projectId);
    const detail = await getAdminAnnouncement(db, projectId, created.id);
    if (!detail) {
        throw new Error("Failed to load created announcement");
    }
    return toAnnouncementDetailDto(detail);
}

export async function updateProjectAnnouncement(
    userId: string,
    organizationId: string,
    projectId: string,
    announcementId: string,
    input: UpdateAnnouncementInput,
    requestId: string | null,
): Promise<AnnouncementDetailDto> {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "editor", db);

    const current = await getAdminAnnouncement(db, projectId, announcementId);
    if (!current) {
        throw ApiError.notFound("ANNOUNCEMENT_NOT_FOUND", "公告不存在");
    }
    assertRowVersion(current.announcement.rowVersion, input.rowVersion);
    await assertKnownChannels(db, projectId, input.scopeChannels);

    const startsAt =
        input.startsAt === undefined
            ? current.announcement.startsAt
            : (
                parseDate(input.startsAt) ?? null
            );
    const endsAt =
        input.endsAt === undefined
            ? current.announcement.endsAt
            : (
                parseDate(input.endsAt) ?? null
            );
    validateTimeWindow(startsAt, endsAt);

    await db.transaction(async (tx) => {
        const [updated] = await tx
            .update(announcements)
            .set({
                ...(
                    input.pinned !== undefined
                        ? { pinned: input.pinned }
                        : {}
                ),
                ...(
                    input.startsAt !== undefined
                        ? { startsAt }
                        : {}
                ),
                ...(
                    input.endsAt !== undefined
                        ? { endsAt }
                        : {}
                ),
                ...(
                    input.scopeChannels !== undefined
                        ? { scopeChannels: input.scopeChannels }
                        : {}
                ),
                ...(
                    input.scopePlatforms !== undefined
                        ? { scopePlatforms: input.scopePlatforms }
                        : {}
                ),
                ...(
                    input.scopePackages !== undefined
                        ? { scopePackages: input.scopePackages }
                        : {}
                ),
                rowVersion: current.announcement.rowVersion + 1,
                updatedAt: new Date(),
            })
            .where(
                and(
                    eq(announcements.projectId, projectId),
                    eq(announcements.id, announcementId),
                    eq(announcements.rowVersion, input.rowVersion),
                ),
            )
            .returning({ id: announcements.id });

        if (!updated) {
            throw ApiError.conflict("ROW_VERSION_CONFLICT", "公告已被修改，请刷新后重试");
        }

        await recordAudit(tx, {
            organizationId,
            actorUserId: userId,
            action: "announcement.updated",
            targetType: "announcement",
            targetId: announcementId,
            metadata: { projectId, fields: Object.keys(input) },
            requestId,
        });
    });

    await invalidateProjectAnnouncementsCache(projectId);
    const detail = await getAdminAnnouncement(db, projectId, announcementId);
    if (!detail) {
        throw ApiError.notFound("ANNOUNCEMENT_NOT_FOUND", "公告不存在");
    }
    return toAnnouncementDetailDto(detail);
}

export async function publishProjectAnnouncement(
    userId: string,
    organizationId: string,
    projectId: string,
    announcementId: string,
    rowVersion: number,
    requestId: string | null,
): Promise<AnnouncementDetailDto> {
    const db = getDb();
    const { project } = await requireProjectRole(
        userId,
        organizationId,
        projectId,
        "maintainer",
        db,
    );

    const current = await getAdminAnnouncement(db, projectId, announcementId);
    if (!current) {
        throw ApiError.notFound("ANNOUNCEMENT_NOT_FOUND", "公告不存在");
    }
    assertRowVersion(current.announcement.rowVersion, rowVersion);

    if (!current.translations.some((translation) => translation.locale === project.defaultLocale)) {
        throw new ApiError(422, "DEFAULT_LOCALE_REQUIRED", "默认语言翻译缺失，不能发布");
    }

    await db.transaction(async (tx) => {
        const [updated] = await tx
            .update(announcements)
            .set({
                state: "published",
                publishedAt: current.announcement.publishedAt ?? new Date(),
                rowVersion: current.announcement.rowVersion + 1,
                updatedAt: new Date(),
            })
            .where(
                and(
                    eq(announcements.projectId, projectId),
                    eq(announcements.id, announcementId),
                    eq(announcements.rowVersion, rowVersion),
                ),
            )
            .returning({ id: announcements.id });

        if (!updated) {
            throw ApiError.conflict("ROW_VERSION_CONFLICT", "公告已被修改，请刷新后重试");
        }

        await recordAudit(tx, {
            organizationId,
            actorUserId: userId,
            action: "announcement.published",
            targetType: "announcement",
            targetId: announcementId,
            metadata: { projectId },
            requestId,
        });
    });

    await invalidateProjectAnnouncementsCache(projectId);
    const detail = await getAdminAnnouncement(db, projectId, announcementId);
    if (!detail) {
        throw ApiError.notFound("ANNOUNCEMENT_NOT_FOUND", "公告不存在");
    }
    return toAnnouncementDetailDto(detail);
}

export async function archiveProjectAnnouncement(
    userId: string,
    organizationId: string,
    projectId: string,
    announcementId: string,
    rowVersion: number,
    requestId: string | null,
): Promise<AnnouncementDetailDto> {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "maintainer", db);

    const current = await getAdminAnnouncement(db, projectId, announcementId);
    if (!current) {
        throw ApiError.notFound("ANNOUNCEMENT_NOT_FOUND", "公告不存在");
    }
    assertRowVersion(current.announcement.rowVersion, rowVersion);

    await db.transaction(async (tx) => {
        const [updated] = await tx
            .update(announcements)
            .set({
                state: "archived",
                rowVersion: current.announcement.rowVersion + 1,
                updatedAt: new Date(),
            })
            .where(
                and(
                    eq(announcements.projectId, projectId),
                    eq(announcements.id, announcementId),
                    eq(announcements.rowVersion, rowVersion),
                ),
            )
            .returning({ id: announcements.id });

        if (!updated) {
            throw ApiError.conflict("ROW_VERSION_CONFLICT", "公告已被修改，请刷新后重试");
        }

        await recordAudit(tx, {
            organizationId,
            actorUserId: userId,
            action: "announcement.archived",
            targetType: "announcement",
            targetId: announcementId,
            metadata: { projectId },
            requestId,
        });
    });

    await invalidateProjectAnnouncementsCache(projectId);
    const detail = await getAdminAnnouncement(db, projectId, announcementId);
    if (!detail) {
        throw ApiError.notFound("ANNOUNCEMENT_NOT_FOUND", "公告不存在");
    }
    return toAnnouncementDetailDto(detail);
}

export async function deleteProjectAnnouncement(
    userId: string,
    organizationId: string,
    projectId: string,
    announcementId: string,
    requestId: string | null,
): Promise<void> {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "editor", db);

    await db.transaction(async (tx) => {
        const [deleted] = await tx
            .delete(announcements)
            .where(
                and(
                    eq(announcements.projectId, projectId),
                    eq(announcements.id, announcementId),
                    eq(announcements.state, "draft"),
                ),
            )
            .returning({ id: announcements.id });

        if (!deleted) {
            const [existing] = await tx
                .select({ state: announcements.state })
                .from(announcements)
                .where(
                    and(
                        eq(announcements.projectId, projectId),
                        eq(announcements.id, announcementId),
                    ),
                )
                .limit(1);
            if (!existing) {
                throw ApiError.notFound("ANNOUNCEMENT_NOT_FOUND", "公告不存在");
            }
            throw ApiError.conflict("ANNOUNCEMENT_NOT_DRAFT", "只有草稿可以删除");
        }

        await recordAudit(tx, {
            organizationId,
            actorUserId: userId,
            action: "announcement.deleted",
            targetType: "announcement",
            targetId: announcementId,
            metadata: { projectId },
            requestId,
        });
    });
    await invalidateProjectAnnouncementsCache(projectId);
}

export async function upsertAnnouncementTranslation(
    userId: string,
    organizationId: string,
    projectId: string,
    announcementId: string,
    localeInput: string,
    input: UpsertTranslationInput,
    requestId: string | null,
): Promise<AnnouncementDetailDto> {
    const db = getDb();
    const { project } = await requireProjectRole(userId, organizationId, projectId, "editor", db);

    const locale = normalizeLocale(localeInput);
    if (!locale || !project.supportedLocales.includes(locale)) {
        throw ApiError.badRequest("LOCALE_NOT_SUPPORTED", "项目不支持该语言");
    }

    const current = await getAdminAnnouncement(db, projectId, announcementId);
    if (!current) {
        throw ApiError.notFound("ANNOUNCEMENT_NOT_FOUND", "公告不存在");
    }

    const existing = current.translations.find((item) => item.locale === locale);
    const actions = (
        input.actions ?? existing?.actions ?? []
    ) as AnnouncementAction[];
    const reviewedAt = input.reviewed === false
        ? null
        : new Date();
    const isDefault = locale === project.defaultLocale;
    const contentChanged =
        !existing ||
        existing.title !== input.title ||
        existing.bodyMarkdown !== input.bodyMarkdown ||
        JSON.stringify(existing.actions) !== JSON.stringify(actions);

    await db.transaction(async (tx) => {
        let sourceVersion = current.announcement.sourceVersion;
        if (isDefault && contentChanged) {
            sourceVersion += 1;
            const [updatedAnnouncement] = await tx
                .update(announcements)
                .set({
                    sourceVersion,
                    rowVersion: current.announcement.rowVersion + 1,
                    updatedAt: new Date(),
                })
                .where(and(
                    eq(announcements.projectId, projectId),
                    eq(announcements.id, announcementId),
                ))
                .returning({ id: announcements.id });

            if (!updatedAnnouncement) {
                throw ApiError.notFound("ANNOUNCEMENT_NOT_FOUND", "公告不存在");
            }
        }

        await tx
            .insert(announcementTranslations)
            .values({
                announcementId,
                locale,
                title: input.title,
                bodyMarkdown: input.bodyMarkdown,
                actions,
                sourceVersion,
                reviewedAt,
                createdBy: userId,
            })
            .onConflictDoUpdate({
                target: [announcementTranslations.announcementId, announcementTranslations.locale],
                set: {
                    title: input.title,
                    bodyMarkdown: input.bodyMarkdown,
                    actions,
                    sourceVersion,
                    reviewedAt,
                    updatedAt: new Date(),
                },
            });

        await recordAudit(tx, {
            organizationId,
            actorUserId: userId,
            action: "announcement.translation_updated",
            targetType: "announcement",
            targetId: announcementId,
            metadata: { projectId, locale, reviewed: input.reviewed !== false },
            requestId,
        });
    });

    await invalidateProjectAnnouncementsCache(projectId);
    const detail = await getAdminAnnouncement(db, projectId, announcementId);
    if (!detail) {
        throw ApiError.notFound("ANNOUNCEMENT_NOT_FOUND", "公告不存在");
    }
    return toAnnouncementDetailDto(detail);
}

export async function copyDefaultAnnouncementTranslation(
    userId: string,
    organizationId: string,
    projectId: string,
    announcementId: string,
    localeInput: string,
    requestId: string | null,
): Promise<AnnouncementDetailDto> {
    const db = getDb();
    const { project } = await requireProjectRole(userId, organizationId, projectId, "editor", db);

    const locale = normalizeLocale(localeInput);
    if (!locale || !project.supportedLocales.includes(locale)) {
        throw ApiError.badRequest("LOCALE_NOT_SUPPORTED", "项目不支持该语言");
    }
    if (locale === project.defaultLocale) {
        throw ApiError.badRequest("INVALID_LOCALE", "默认语言不需要复制");
    }

    const current = await getAdminAnnouncement(db, projectId, announcementId);
    if (!current) {
        throw ApiError.notFound("ANNOUNCEMENT_NOT_FOUND", "公告不存在");
    }

    const source = current.translations.find(
        (translation) => translation.locale === project.defaultLocale,
    );
    if (!source) {
        throw ApiError.conflict("DEFAULT_LOCALE_REQUIRED", "默认语言翻译不存在");
    }

    await db.transaction(async (tx) => {
        await tx
            .insert(announcementTranslations)
            .values({
                announcementId,
                locale,
                title: source.title,
                bodyMarkdown: source.bodyMarkdown,
                actions: source.actions,
                sourceVersion: current.announcement.sourceVersion,
                reviewedAt: null,
                createdBy: userId,
            })
            .onConflictDoUpdate({
                target: [announcementTranslations.announcementId, announcementTranslations.locale],
                set: {
                    title: source.title,
                    bodyMarkdown: source.bodyMarkdown,
                    actions: source.actions,
                    sourceVersion: current.announcement.sourceVersion,
                    reviewedAt: null,
                    updatedAt: new Date(),
                },
            });

        await recordAudit(tx, {
            organizationId,
            actorUserId: userId,
            action: "announcement.translation_copied",
            targetType: "announcement",
            targetId: announcementId,
            metadata: { projectId, locale, sourceLocale: project.defaultLocale },
            requestId,
        });
    });

    await invalidateProjectAnnouncementsCache(projectId);
    const detail = await getAdminAnnouncement(db, projectId, announcementId);
    if (!detail) {
        throw ApiError.notFound("ANNOUNCEMENT_NOT_FOUND", "公告不存在");
    }
    return toAnnouncementDetailDto(detail);
}

export async function getAnnouncementTranslation(
    userId: string,
    organizationId: string,
    projectId: string,
    announcementId: string,
    localeInput: string,
): Promise<AnnouncementTranslationDto> {
    await requireProjectRole(userId, organizationId, projectId, "viewer");
    const locale = normalizeLocale(localeInput);
    if (!locale) {
        throw ApiError.badRequest("LOCALE_NOT_SUPPORTED", "不支持的语言");
    }

    const current = await getAdminAnnouncement(getDb(), projectId, announcementId);
    if (!current) {
        throw ApiError.notFound("ANNOUNCEMENT_NOT_FOUND", "公告不存在");
    }

    const translation = current.translations.find((item) => item.locale === locale);
    if (!translation) {
        throw ApiError.notFound("TRANSLATION_NOT_FOUND", "翻译不存在");
    }

    return toTranslationDetail(translation, current.announcement.sourceVersion);
}

export async function deleteAnnouncementTranslation(
    userId: string,
    organizationId: string,
    projectId: string,
    announcementId: string,
    localeInput: string,
    requestId: string | null,
): Promise<void> {
    const db = getDb();
    const { project } = await requireProjectRole(userId, organizationId, projectId, "editor", db);

    const locale = normalizeLocale(localeInput);
    if (!locale) {
        throw ApiError.badRequest("LOCALE_NOT_SUPPORTED", "不支持的语言");
    }
    if (locale === project.defaultLocale) {
        throw ApiError.conflict("DEFAULT_LOCALE_REQUIRED", "默认语言翻译不能删除");
    }

    const current = await getAdminAnnouncement(db, projectId, announcementId);
    if (!current) {
        throw ApiError.notFound("ANNOUNCEMENT_NOT_FOUND", "公告不存在");
    }

    await db.transaction(async (tx) => {
        const [deleted] = await tx
            .delete(announcementTranslations)
            .where(
                and(
                    eq(announcementTranslations.announcementId, announcementId),
                    eq(announcementTranslations.locale, locale),
                ),
            )
            .returning({ locale: announcementTranslations.locale });

        if (!deleted) {
            throw ApiError.notFound("TRANSLATION_NOT_FOUND", "翻译不存在");
        }

        await recordAudit(tx, {
            organizationId,
            actorUserId: userId,
            action: "announcement.translation_deleted",
            targetType: "announcement",
            targetId: announcementId,
            metadata: { projectId, locale },
            requestId,
        });
    });
    await invalidateProjectAnnouncementsCache(projectId);
}

export async function listPublicProjectAnnouncements(input: {
    orgSlug: string;
    projectSlug: string;
    query: {
        locale?: string;
        channel?: string;
        platform?: string;
        package?: string;
        cursor?: string;
        limit: number;
    };
    acceptLanguage: string | null;
}): Promise<{
    items: PublicAnnouncementDto[];
    nextCursor: string | null;
    requestedLocale: string;
    maxAge: number;
    stale: boolean;
}> {
    const db = getDb();
    const project = await getProjectBySlugs(db, input.orgSlug, input.projectSlug);
    if (!project) {
        throw ApiError.notFound("PROJECT_NOT_FOUND", "项目不存在");
    }

    const negotiation = negotiateLocale({
        query: input.query.locale,
        acceptLanguage: input.acceptLanguage,
        supported: SUPPORTED_LOCALE_CODES,
        defaultLocale: project.defaultLocale,
    });

    let cursor: AnnouncementCursor | null = null;
    if (input.query.cursor) {
        const decoded = decodeCursor(input.query.cursor, cursorSchema);
        if (!decoded) {
            throw ApiError.badRequest("INVALID_CURSOR", "游标无效");
        }
        cursor = decoded;
    }

    const ns = await getNamespaceVersion(`pub:ns:ann:${project.id}`);
    const cacheKey = [
        `pub:ann:${project.id}:v${ns}:list`,
        negotiation.locale,
        input.query.channel ?? "",
        input.query.platform ?? "",
        input.query.package ?? "",
        input.query.cursor ?? "",
        String(input.query.limit),
    ].join(":");

    const loadFresh = async () => {
        const now = new Date();
        const [{ rows, hasMore }, nextChangeAt] = await Promise.all([
            listPublicAnnouncements(
                db,
                project.id,
                {
                    channel: input.query.channel,
                    platform: input.query.platform,
                    package: input.query.package,
                },
                cursor,
                input.query.limit,
            ),
            getNextAnnouncementVisibilityChange(db, project.id, now),
        ]);

        const items = rows
            .map((row) =>
                toPublicAnnouncementDto({
                    ...row,
                    requestedLocale: negotiation.locale,
                    projectDefaultLocale: project.defaultLocale,
                }),
            )
            .filter((item): item is PublicAnnouncementDto => item !== null);

        const last = rows.at(-1);
        const nextCursor =
            hasMore && last?.announcement.publishedAt
                ? encodeCursor({
                    pinned: last.announcement.pinned,
                    publishedAt: last.announcement.publishedAt.toISOString(),
                    id: last.announcement.id,
                })
                : null;

        return {
            items,
            nextCursor,
            requestedLocale: negotiation.locale,
            nextChangeAt: nextChangeAt
                ? nextChangeAt.toISOString()
                : null,
        };
    };

    let cached = await getOrLoadCached({
        kind: "announcements_list",
        key: cacheKey,
        ttlSeconds: 60,
        loader: loadFresh,
    });

    // If a scheduled starts_at/ends_at boundary passed while cached, refresh immediately
    if (
        !cached.stale &&
        cached.value.nextChangeAt &&
        Date.parse(cached.value.nextChangeAt) <= Date.now()
    ) {
        await invalidateProjectAnnouncementsCache(project.id);
        cached = { value: await loadFresh(), stale: false };
    }

    if (cached.value.items.some((item) => item.fallbackUsed)) {
        getMetrics().i18nFallbacksTotal.inc({ resource: "announcement" });
    }

    const maxAge = computeAnnouncementCacheMaxAge(
        cached.value.nextChangeAt
            ? new Date(cached.value.nextChangeAt)
            : null,
    );

    return {
        items: cached.value.items,
        nextCursor: cached.value.nextCursor,
        requestedLocale: cached.value.requestedLocale,
        maxAge,
        stale: cached.stale,
    };
}

export async function getPublicProjectAnnouncement(input: {
    orgSlug: string;
    projectSlug: string;
    announcementId: string;
    locale?: string;
    acceptLanguage: string | null;
}): Promise<{
    announcement: PublicAnnouncementDto;
    requestedLocale: string;
    maxAge: number;
    stale: boolean;
}> {
    const db = getDb();
    const project = await getProjectBySlugs(db, input.orgSlug, input.projectSlug);
    if (!project) {
        throw ApiError.notFound("PROJECT_NOT_FOUND", "项目不存在");
    }

    const negotiation = negotiateLocale({
        query: input.locale,
        acceptLanguage: input.acceptLanguage,
        supported: SUPPORTED_LOCALE_CODES,
        defaultLocale: project.defaultLocale,
    });

    const ns = await getNamespaceVersion(`pub:ns:ann:${project.id}`);
    const cacheKey = `pub:ann:${project.id}:v${ns}:detail:${input.announcementId}:${negotiation.locale}`;

    const loadFresh = async () => {
        const row = await getPublicAnnouncement(db, project.id, input.announcementId);
        if (!row) {
            throw ApiError.notFound("ANNOUNCEMENT_NOT_FOUND", "公告不存在");
        }
        const announcement = toPublicAnnouncementDto({
            ...row,
            requestedLocale: negotiation.locale,
            projectDefaultLocale: project.defaultLocale,
        });
        if (!announcement) {
            throw ApiError.notFound("ANNOUNCEMENT_NOT_FOUND", "公告没有可用翻译");
        }
        return {
            announcement,
            requestedLocale: negotiation.locale,
            endsAt: row.announcement.endsAt
                ? row.announcement.endsAt.toISOString()
                : null,
        };
    };

    let cached = await getOrLoadCached({
        kind: "announcements_detail",
        key: cacheKey,
        ttlSeconds: 60,
        loader: loadFresh,
    });

    if (!cached.stale && cached.value.endsAt && Date.parse(cached.value.endsAt) <= Date.now()) {
        await invalidateProjectAnnouncementsCache(project.id);
        cached = { value: await loadFresh(), stale: false };
    }

    if (cached.value.announcement.fallbackUsed) {
        getMetrics().i18nFallbacksTotal.inc({ resource: "announcement" });
    }

    const maxAge = computeAnnouncementCacheMaxAge(
        cached.value.endsAt
            ? new Date(cached.value.endsAt)
            : null,
    );

    return {
        announcement: cached.value.announcement,
        requestedLocale: cached.value.requestedLocale,
        maxAge,
        stale: cached.stale,
    };
}

export type { SupportedLocale };
