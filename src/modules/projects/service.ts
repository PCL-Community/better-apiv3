import { bumpNamespaceVersion } from "@/infrastructure/cache/public-cache";
import { type Database, getDb } from "@/infrastructure/db";
import { isForeignKeyViolation, isUniqueViolation } from "@/infrastructure/db/errors";
import {
    announcements,
    announcementTranslations,
    automationChannels,
    automationPlans,
    buildProfiles,
    channels,
    organizations,
    projects,
    projectTargets,
    releaseDrafts,
} from "@/infrastructure/db/schema";
import { ApiError } from "@/infrastructure/http/errors";
import { DEFAULT_LOCALE, normalizeProjectLocale } from "@/infrastructure/i18n/locales";
import type { OrgRole } from "@/modules/access/roles";
import { requireLockedOrganizationRole, requireOrganizationRole } from "@/modules/access/service";
import { recordAudit } from "@/modules/audit/service";
import { preserveLegacyNotes, syncDefaultNotes } from "@/modules/releases/notes";
import { and, eq, sql } from "drizzle-orm";
import { cache } from "react";

import {
    findLocaleInUse,
    getChannel,
    getProject,
    getTarget,
    listChannels,
    listProjects,
    listTargets,
} from "./queries";
import type {
    ChannelDto,
    CreateChannelInput,
    CreateProjectInput,
    CreateTargetInput,
    ProjectDto,
    TargetDto,
    UpdateChannelInput,
    UpdateProjectInput,
    UpdateTargetInput,
} from "./schemas";

function toProjectDto(project: typeof projects.$inferSelect): ProjectDto {
    return {
        id: project.id,
        organizationId: project.organizationId,
        slug: project.slug,
        name: project.name,
        visibility: "public",
        defaultLocale: project.defaultLocale,
        supportedLocales: project.supportedLocales,
        features: project.features,
        createdAt: project.createdAt.toISOString(),
        updatedAt: project.updatedAt.toISOString(),
    };
}

function toTargetDto(target: typeof projectTargets.$inferSelect): TargetDto {
    return {
        id: target.id,
        organizationId: target.organizationId,
        projectId: target.projectId,
        platform: target.platform,
        arch: target.arch,
        packageFormat: target.packageFormat,
        delivery: target.delivery,
        label: target.label,
        createdAt: target.createdAt.toISOString(),
    };
}

function toChannelDto(channel: typeof channels.$inferSelect): ChannelDto {
    return {
        id: channel.id,
        organizationId: channel.organizationId,
        projectId: channel.projectId,
        slug: channel.slug,
        name: channel.name,
        revision: channel.revision,
        createdAt: channel.createdAt.toISOString(),
        updatedAt: channel.updatedAt.toISOString(),
    };
}

function validateLocaleConfig(defaultLocale: string, supportedLocales: readonly string[]) {
    const normalizedDefault = normalizeProjectLocale(defaultLocale);
    const normalizedSupported = supportedLocales.map((locale) => {
        const code = normalizeProjectLocale(locale);
        if (!code) {
            throw ApiError.badRequest("INVALID_LOCALE_CONFIG", "语言代码格式不正确");
        }
        return code;
    });

    if (!normalizedDefault || new Set(normalizedSupported).size !== normalizedSupported.length) {
        throw ApiError.badRequest("INVALID_LOCALE_CONFIG", "语言配置无效或有重复");
    }
    if (normalizedSupported.length === 0) {
        throw ApiError.badRequest("INVALID_LOCALE_CONFIG", "至少需要一个支持的语言");
    }
    if (!normalizedSupported.includes(normalizedDefault)) {
        throw ApiError.badRequest("INVALID_LOCALE_CONFIG", "默认语言必须在支持的语言中");
    }

    return { defaultLocale: normalizedDefault, supportedLocales: normalizedSupported };
}

const projectForRender = cache(getProject);

export async function requireProjectRole(
    userId: string,
    organizationId: string,
    projectId: string,
    requiredRole: OrgRole,
    db: Database = getDb(),
    lock?: "share" | "update",
): Promise<{ role: OrgRole; project: typeof projects.$inferSelect }> {
    const { role } = await requireOrganizationRole(userId, organizationId, requiredRole, db);
    const project =
        requiredRole === "viewer" && !lock
            ? await projectForRender(db, organizationId, projectId)
            : await getProject(db, organizationId, projectId, lock);
    if (!project) {
        throw ApiError.notFound("PROJECT_NOT_FOUND", "项目不存在");
    }
    return { role, project };
}

export async function listOrganizationProjects(
    userId: string,
    organizationId: string,
): Promise<ProjectDto[]> {
    await requireOrganizationRole(userId, organizationId, "viewer");
    const rows = await listProjects(getDb(), organizationId);
    return rows.map(toProjectDto);
}

export async function createProject(
    userId: string,
    organizationId: string,
    input: CreateProjectInput,
    requestId: string | null,
): Promise<ProjectDto> {
    const db = getDb();
    await requireOrganizationRole(userId, organizationId, "editor", db);

    const defaultLocale = input.defaultLocale ?? input.supportedLocales?.[0] ?? DEFAULT_LOCALE;
    const supportedLocales = input.supportedLocales ?? [defaultLocale];
    const localeConfig = validateLocaleConfig(defaultLocale, supportedLocales);

    const channelInputs = input.channels ?? [{ slug: "stable", name: "稳定版" }];
    const seenChannels = new Set<string>();
    for (const channel of channelInputs) {
        if (seenChannels.has(channel.slug)) {
            throw ApiError.badRequest("DUPLICATE_CHANNEL", `频道 slug 重复：${channel.slug}`);
        }
        seenChannels.add(channel.slug);
    }

    try {
        const created = await db.transaction(async (tx) => {
            await requireLockedOrganizationRole(tx, userId, organizationId, "editor");
            const [project] = await tx
                .insert(projects)
                .values({
                    organizationId,
                    slug: input.slug,
                    name: input.name,
                    defaultLocale: localeConfig.defaultLocale,
                    supportedLocales: localeConfig.supportedLocales,
                    features: input.features ?? {},
                })
                .returning();

            if (!project) {
                throw new Error("Failed to create project");
            }

            await tx.insert(channels).values(
                channelInputs.map(({ slug, name }) => ({
                    organizationId,
                    projectId: project.id,
                    slug,
                    name,
                })),
            );

            await recordAudit(tx, {
                organizationId,
                actorUserId: userId,
                action: "project.created",
                targetType: "project",
                targetId: project.id,
                metadata: {
                    slug: project.slug,
                    name: project.name,
                    defaultLocale: project.defaultLocale,
                    channels: channelInputs.map((channel) => channel.slug),
                },
                requestId,
            });

            return project;
        });

        return toProjectDto(created);
    } catch (error) {
        if (isUniqueViolation(error)) {
            throw ApiError.conflict("PROJECT_SLUG_CONFLICT", "项目 slug 已存在");
        }
        throw error;
    }
}

export async function getOrganizationProject(
    userId: string,
    organizationId: string,
    projectId: string,
): Promise<ProjectDto> {
    const { project } = await requireProjectRole(userId, organizationId, projectId, "viewer");
    return toProjectDto(project);
}

export async function updateProject(
    userId: string,
    organizationId: string,
    projectId: string,
    input: UpdateProjectInput,
    requestId: string | null,
): Promise<ProjectDto> {
    const changesLocales =
        input.defaultLocale !== undefined || input.supportedLocales !== undefined;
    const db = getDb();
    await requireOrganizationRole(userId, organizationId, changesLocales ? "maintainer" : "editor");
    const updated = await db.transaction(async (tx) => {
        await requireLockedOrganizationRole(
            tx,
            userId,
            organizationId,
            changesLocales ? "maintainer" : "editor",
        );
        const { project } = await requireProjectRole(
            userId,
            organizationId,
            projectId,
            changesLocales ? "maintainer" : "editor",
            tx,
            changesLocales ? "update" : undefined,
        );
        const patch: Partial<typeof projects.$inferInsert> = { updatedAt: new Date() };
        if (input.name !== undefined) {
            patch.name = input.name;
        }
        if (changesLocales) {
            const localeConfig = validateLocaleConfig(
                input.defaultLocale ?? project.defaultLocale,
                input.supportedLocales ?? project.supportedLocales,
            );
            const removed = project.supportedLocales.filter(
                (locale) => !localeConfig.supportedLocales.includes(locale),
            );
            const inUse = await findLocaleInUse(tx, projectId, removed);
            if (inUse) {
                throw ApiError.conflict(
                    "LOCALE_IN_USE",
                    `语言 ${inUse} 仍有公告翻译，不能直接移除`,
                );
            }
            if (project.defaultLocale !== localeConfig.defaultLocale) {
                await preserveLegacyNotes(tx, projectId, project.defaultLocale);
                await syncDefaultNotes(tx, projectId, localeConfig.defaultLocale);
                await tx
                    .update(announcements)
                    .set({
                        sourceVersion: sql`${announcements.sourceVersion} + 1`,
                        rowVersion: sql`${announcements.rowVersion} + 1`,
                    })
                    .where(eq(announcements.projectId, projectId));
                await tx
                    .update(announcementTranslations)
                    .set({ sourceVersion: announcements.sourceVersion })
                    .from(announcements)
                    .where(
                        and(
                            eq(announcements.projectId, projectId),
                            eq(announcementTranslations.announcementId, announcements.id),
                            eq(announcementTranslations.locale, localeConfig.defaultLocale),
                        ),
                    );
            }
            patch.defaultLocale = localeConfig.defaultLocale;
            patch.supportedLocales = localeConfig.supportedLocales;
        }
        if (input.features !== undefined) {
            patch.features = input.features;
        }

        const [row] = await tx
            .update(projects)
            .set(patch)
            .where(and(eq(projects.organizationId, organizationId), eq(projects.id, projectId)))
            .returning();

        if (!row) {
            throw ApiError.notFound("PROJECT_NOT_FOUND", "项目不存在");
        }

        await recordAudit(tx, {
            organizationId,
            actorUserId: userId,
            action: "project.updated",
            targetType: "project",
            targetId: projectId,
            metadata: {
                fields: Object.keys(input),
                defaultLocale: row.defaultLocale,
                supportedLocales: row.supportedLocales,
            },
            requestId,
        });

        return row;
    });

    if (changesLocales) {
        const [org] = await db
            .select({ slug: organizations.slug })
            .from(organizations)
            .where(eq(organizations.id, organizationId));
        if (org) {
            await bumpNamespaceVersion(
                `pub:ns:project:${org.slug}:${updated.slug}`,
                `pub:project:${org.slug}:${updated.slug}:`,
            );
        }
    }
    return toProjectDto(updated);
}

export async function listProjectTargets(
    userId: string,
    organizationId: string,
    projectId: string,
): Promise<TargetDto[]> {
    await requireProjectRole(userId, organizationId, projectId, "viewer");
    const rows = await listTargets(getDb(), projectId);
    return rows.map(toTargetDto);
}

export async function createProjectTarget(
    userId: string,
    organizationId: string,
    projectId: string,
    input: CreateTargetInput,
    requestId: string | null,
): Promise<TargetDto> {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "editor", db);

    try {
        const created = await db.transaction(async (tx) => {
            await requireLockedOrganizationRole(tx, userId, organizationId, "editor");
            const [target] = await tx
                .insert(projectTargets)
                .values({
                    organizationId,
                    projectId,
                    platform: input.platform,
                    arch: input.arch,
                    packageFormat: input.packageFormat,
                    delivery: input.delivery ?? "direct",
                    label: input.label ?? null,
                })
                .returning();

            if (!target) {
                throw new Error("Failed to create project target");
            }

            await recordAudit(tx, {
                organizationId,
                actorUserId: userId,
                action: "project.target_created",
                targetType: "project_target",
                targetId: target.id,
                metadata: {
                    projectId,
                    platform: target.platform,
                    arch: target.arch,
                    packageFormat: target.packageFormat,
                    delivery: target.delivery,
                },
                requestId,
            });

            return target;
        });

        return toTargetDto(created);
    } catch (error) {
        if (isUniqueViolation(error)) {
            throw ApiError.conflict("TARGET_EXISTS", "该平台、架构和安装包的目标已存在");
        }
        throw error;
    }
}

export async function updateProjectTarget(
    userId: string,
    organizationId: string,
    projectId: string,
    targetId: string,
    input: UpdateTargetInput,
    requestId: string | null,
): Promise<TargetDto> {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "editor", db);

    const target = await getTarget(db, projectId, targetId);
    if (!target) {
        throw ApiError.notFound("TARGET_NOT_FOUND", "目标不存在");
    }

    const updated = await db.transaction(async (tx) => {
        await requireLockedOrganizationRole(tx, userId, organizationId, "editor");
        const [row] = await tx
            .update(projectTargets)
            .set({ label: input.label ?? null })
            .where(and(eq(projectTargets.projectId, projectId), eq(projectTargets.id, targetId)))
            .returning();

        if (!row) {
            throw ApiError.notFound("TARGET_NOT_FOUND", "目标不存在");
        }

        await recordAudit(tx, {
            organizationId,
            actorUserId: userId,
            action: "project.target_updated",
            targetType: "project_target",
            targetId,
            metadata: { projectId, label: row.label },
            requestId,
        });

        return row;
    });

    return toTargetDto(updated);
}

export async function targetChannels(projectId: string, db: Database = getDb()) {
    return db
        .select({
            id: channels.id,
            name: channels.name,
            targetIds: sql<string[]>`${automationChannels.settings}->'targetIds'`,
        })
        .from(channels)
        .innerJoin(automationChannels, eq(automationChannels.channelId, channels.id))
        .where(eq(channels.projectId, projectId))
        .orderBy(channels.name);
}

export async function deleteProjectTarget(
    userId: string,
    organizationId: string,
    projectId: string,
    targetId: string,
    requestId: string | null,
): Promise<void> {
    const db = getDb();
    try {
        await requireOrganizationRole(userId, organizationId, "editor");
        await db.transaction(async (tx) => {
            await requireLockedOrganizationRole(tx, userId, organizationId, "editor");
            await requireProjectRole(userId, organizationId, projectId, "editor", tx, "update");
            const usage = await targetChannels(projectId, tx);
            const [source] = await tx
                .select({ profile: buildProfiles.profile })
                .from(buildProfiles)
                .where(eq(buildProfiles.projectId, projectId));
            if (
                source?.profile.targetIds.includes(targetId)
                || usage.some((channel) => channel.targetIds.includes(targetId))
            ) {
                throw ApiError.conflict(
                    "TARGET_IN_USE",
                    "请先从仓库构建描述和频道设置中移除此目标并重新导入",
                );
            }
            const [deleted] = await tx
                .delete(projectTargets)
                .where(
                    and(eq(projectTargets.projectId, projectId), eq(projectTargets.id, targetId)),
                )
                .returning({ id: projectTargets.id, packageFormat: projectTargets.packageFormat });

            if (!deleted) {
                throw ApiError.notFound("TARGET_NOT_FOUND", "目标不存在");
            }

            await recordAudit(tx, {
                organizationId,
                actorUserId: userId,
                action: "project.target_deleted",
                targetType: "project_target",
                targetId: deleted.id,
                metadata: { projectId, packageFormat: deleted.packageFormat },
                requestId,
            });
        });
    } catch (error) {
        if (isForeignKeyViolation(error)) {
            throw ApiError.conflict("TARGET_IN_USE", "目标已被产物或清单引用，无法删除");
        }
        throw error;
    }
}

export async function listProjectChannels(
    userId: string,
    organizationId: string,
    projectId: string,
): Promise<ChannelDto[]> {
    await requireProjectRole(userId, organizationId, projectId, "viewer");
    const rows = await listChannels(getDb(), projectId);
    return rows.map(toChannelDto);
}

export async function createProjectChannel(
    userId: string,
    organizationId: string,
    projectId: string,
    input: CreateChannelInput,
    requestId: string | null,
): Promise<ChannelDto> {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "editor", db);

    try {
        const created = await db.transaction(async (tx) => {
            await requireLockedOrganizationRole(tx, userId, organizationId, "editor");
            const [channel] = await tx
                .insert(channels)
                .values({
                    organizationId,
                    projectId,
                    slug: input.slug,
                    name: input.name,
                })
                .returning();

            if (!channel) {
                throw new Error("Failed to create channel");
            }

            await recordAudit(tx, {
                organizationId,
                actorUserId: userId,
                action: "project.channel_created",
                targetType: "channel",
                targetId: channel.id,
                metadata: { projectId, slug: channel.slug },
                requestId,
            });

            return channel;
        });

        return toChannelDto(created);
    } catch (error) {
        if (isUniqueViolation(error)) {
            throw ApiError.conflict("CHANNEL_EXISTS", "频道 slug 已存在");
        }
        throw error;
    }
}

export async function updateProjectChannel(
    userId: string,
    organizationId: string,
    projectId: string,
    channelId: string,
    input: UpdateChannelInput,
    requestId: string | null,
): Promise<ChannelDto> {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "editor", db);

    const channel = await getChannel(db, projectId, channelId);
    if (!channel) {
        throw ApiError.notFound("CHANNEL_NOT_FOUND", "频道不存在");
    }

    const updated = await db.transaction(async (tx) => {
        await requireLockedOrganizationRole(tx, userId, organizationId, "editor");
        const patch: Partial<typeof channels.$inferInsert> = { updatedAt: new Date() };
        if (input.name !== undefined) {
            patch.name = input.name;
        }
        const [row] = await tx
            .update(channels)
            .set(patch)
            .where(and(eq(channels.projectId, projectId), eq(channels.id, channelId)))
            .returning();

        if (!row) {
            throw ApiError.notFound("CHANNEL_NOT_FOUND", "频道不存在");
        }

        await recordAudit(tx, {
            organizationId,
            actorUserId: userId,
            action: "project.channel_updated",
            targetType: "channel",
            targetId: channelId,
            metadata: { projectId, fields: Object.keys(input) },
            requestId,
        });

        return row;
    });

    return toChannelDto(updated);
}

export async function deleteProjectChannel(
    userId: string,
    organizationId: string,
    projectId: string,
    channelId: string,
    requestId: string | null,
): Promise<void> {
    const db = getDb();
    try {
        await requireOrganizationRole(userId, organizationId, "editor");
        await db.transaction(async (tx) => {
            await requireLockedOrganizationRole(tx, userId, organizationId, "editor");
            const { role } = await requireProjectRole(
                userId,
                organizationId,
                projectId,
                "editor",
                tx,
                "update",
            );
            const [channel] = await tx
                .select({
                    configured: automationChannels.channelId,
                    slug: channels.slug,
                    planId: automationPlans.id,
                    draftId: releaseDrafts.id,
                })
                .from(channels)
                .leftJoin(automationChannels, eq(automationChannels.channelId, channels.id))
                .leftJoin(releaseDrafts, eq(releaseDrafts.channelId, channels.id))
                .leftJoin(
                    automationPlans,
                    eq(automationPlans.channelId, automationChannels.channelId),
                )
                .where(and(eq(channels.projectId, projectId), eq(channels.id, channelId)))
                .for("update", { of: channels })
                .limit(1);

            if (!channel) {
                throw ApiError.notFound("CHANNEL_NOT_FOUND", "频道不存在");
            }
            if (channel.configured && role !== "owner") {
                throw ApiError.forbidden(
                    "INSUFFICIENT_ROLE",
                    "只有所有者可以删除已配置自动发布的频道",
                );
            }
            if (channel.draftId) {
                throw ApiError.conflict("CHANNEL_HAS_DRAFTS", "频道仍有发布草稿，不能删除");
            }
            if (channel.planId) {
                throw ApiError.conflict("CHANNEL_DEPLOYED", "频道已有发布任务，不能删除");
            }
            const [referenced] = await tx
                .select({ id: announcements.id })
                .from(announcements)
                .where(
                    and(
                        eq(announcements.projectId, projectId),
                        sql`${channel.slug} = ANY(${announcements.scopeChannels})`,
                    ),
                )
                .limit(1);
            if (referenced) {
                throw ApiError.conflict(
                    "CHANNEL_HAS_ANNOUNCEMENTS",
                    "请先调整引用此频道的公告范围",
                );
            }
            const remaining = await tx
                .select({ id: channels.id })
                .from(channels)
                .where(eq(channels.projectId, projectId))
                .limit(2);
            if (remaining.length <= 1) {
                throw ApiError.conflict("LAST_CHANNEL", "项目至少保留一个频道");
            }

            const [deleted] = await tx
                .delete(channels)
                .where(and(eq(channels.projectId, projectId), eq(channels.id, channelId)))
                .returning({ id: channels.id, slug: channels.slug });

            if (!deleted) {
                throw ApiError.notFound("CHANNEL_NOT_FOUND", "频道不存在");
            }

            await recordAudit(tx, {
                organizationId,
                actorUserId: userId,
                action: "project.channel_deleted",
                targetType: "channel",
                targetId: deleted.id,
                metadata: { projectId, slug: deleted.slug },
                requestId,
            });
        });
    } catch (error) {
        if (isForeignKeyViolation(error)) {
            throw ApiError.conflict("CHANNEL_DEPLOYED", "频道仍有关联的发布记录，不能删除");
        }
        throw error;
    }
}
