import { bumpNamespaceVersion } from "@/infrastructure/cache/public-cache";
import { type Database, getDb } from "@/infrastructure/db";
import { isForeignKeyViolation, isUniqueViolation } from "@/infrastructure/db/errors";
import {
    channels,
    channelSignatureRequirements,
    organizations,
    projects,
    projectTargets,
} from "@/infrastructure/db/schema";
import { ApiError } from "@/infrastructure/http/errors";
import { normalizeLocale, type SupportedLocale } from "@/infrastructure/i18n/locales";
import type { OrgRole } from "@/modules/access/roles";
import { requireOrganizationRole } from "@/modules/access/service";
import { recordAudit } from "@/modules/audit/service";
import { and, eq } from "drizzle-orm";

import {
    getChannel,
    getProject,
    getTarget,
    hasTranslationForLocale,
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
        patchSupported: target.patchSupported,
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
        currentDeploymentId: channel.currentDeploymentId,
        revision: channel.revision,
        signaturePolicy: channel.signaturePolicy,
        createdAt: channel.createdAt.toISOString(),
        updatedAt: channel.updatedAt.toISOString(),
    };
}

function normalizeLocaleList(locales: readonly string[]): SupportedLocale[] {
    const result: SupportedLocale[] = [];
    for (const locale of locales) {
        const normalized = normalizeLocale(locale);
        if (normalized && !result.includes(normalized)) {
            result.push(normalized);
        }
    }
    return result;
}

function validateLocaleConfig(
    defaultLocale: string,
    supportedLocales: readonly string[],
): { defaultLocale: SupportedLocale; supportedLocales: SupportedLocale[] } {
    const normalizedDefault = normalizeLocale(defaultLocale);
    const normalizedSupported = normalizeLocaleList(supportedLocales);

    if (!normalizedDefault) {
        throw ApiError.badRequest("INVALID_LOCALE_CONFIG", "默认语言不受支持");
    }
    if (normalizedSupported.length === 0) {
        throw ApiError.badRequest("INVALID_LOCALE_CONFIG", "至少需要一个支持的语言");
    }
    if (!normalizedSupported.includes(normalizedDefault)) {
        throw ApiError.badRequest("INVALID_LOCALE_CONFIG", "默认语言必须在支持的语言中");
    }

    return { defaultLocale: normalizedDefault, supportedLocales: normalizedSupported };
}

export async function requireProjectRole(
    userId: string,
    organizationId: string,
    projectId: string,
    requiredRole: OrgRole,
    db: Database = getDb(),
): Promise<{ role: OrgRole; project: typeof projects.$inferSelect }> {
    const { role } = await requireOrganizationRole(userId, organizationId, requiredRole, db);
    const project = await getProject(db, organizationId, projectId);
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

    const defaultLocale = input.defaultLocale ?? "zh-CN";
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

            const createdChannels = await tx
                .insert(channels)
                .values(
                    channelInputs.map((channel) => (
                        {
                            organizationId,
                            projectId: project.id,
                            slug: channel.slug,
                            name: channel.name,
                        }
                    )),
                )
                .returning({ id: channels.id });
            if (createdChannels.length > 0) {
                await tx.insert(channelSignatureRequirements).values(
                    createdChannels.flatMap((channel) => [
                        {
                            channelId: channel.id,
                            scheme: "ml-dsa-87" as const,
                            required: true,
                            minKeyCount: 1,
                        },
                        {
                            channelId: channel.id,
                            scheme: "rsa-4096" as const,
                            required: true,
                            minKeyCount: 1,
                        },
                    ]),
                );
            }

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
    const needsMaintainer = input.defaultLocale !== undefined || input.supportedLocales
                            !== undefined;
    const { project } = await requireProjectRole(
        userId,
        organizationId,
        projectId,
        needsMaintainer
            ? "maintainer"
            : "editor",
    );

    const nextDefaultLocale = input.defaultLocale ?? project.defaultLocale;
    const nextSupportedLocales = input.supportedLocales ?? project.supportedLocales;
    const localeConfig =
        needsMaintainer || input.defaultLocale !== undefined
            ? validateLocaleConfig(nextDefaultLocale, nextSupportedLocales)
            : {
                defaultLocale: project.defaultLocale,
                supportedLocales: project.supportedLocales,
            };

    if (input.supportedLocales) {
        const removed = project.supportedLocales.filter(
            (locale) => !localeConfig.supportedLocales.includes(locale as SupportedLocale),
        );
        for (const locale of removed) {
            if (await hasTranslationForLocale(getDb(), projectId, locale)) {
                throw ApiError.conflict(
                    "LOCALE_IN_USE",
                    `语言 ${locale} 仍有公告翻译，不能直接移除`,
                );
            }
        }
    }

    const db = getDb();
    const updated = await db.transaction(async (tx) => {
        const patch: Partial<typeof projects.$inferInsert> = { updatedAt: new Date() };
        if (input.name !== undefined) {
            patch.name = input.name;
        }
        if (input.defaultLocale !== undefined || input.supportedLocales !== undefined) {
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

    if (input.defaultLocale !== undefined) {
        const [org] = await db.select({ slug: organizations.slug }).from(organizations)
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
            const [target] = await tx
                .insert(projectTargets)
                .values({
                    organizationId,
                    projectId,
                    platform: input.platform,
                    arch: input.arch,
                    packageFormat: input.packageFormat,
                    delivery: input.delivery ?? "direct",
                    patchSupported: input.delivery !== "package_repo" && (
                        input.patchSupported ?? true
                    ),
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

export async function deleteProjectTarget(
    userId: string,
    organizationId: string,
    projectId: string,
    targetId: string,
    requestId: string | null,
): Promise<void> {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "editor", db);

    try {
        await db.transaction(async (tx) => {
            const [deleted] = await tx
                .delete(projectTargets)
                .where(and(
                    eq(projectTargets.projectId, projectId),
                    eq(projectTargets.id, targetId),
                ))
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
            const [channel] = await tx
                .insert(channels)
                .values({
                    organizationId,
                    projectId,
                    slug: input.slug,
                    name: input.name,
                    signaturePolicy: input.signaturePolicy ?? "manifest",
                })
                .returning();

            if (!channel) {
                throw new Error("Failed to create channel");
            }

            await tx.insert(channelSignatureRequirements).values([
                { channelId: channel.id, scheme: "ml-dsa-87", required: true, minKeyCount: 1 },
                { channelId: channel.id, scheme: "rsa-4096", required: true, minKeyCount: 1 },
            ]);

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
        const patch: Partial<typeof channels.$inferInsert> = { updatedAt: new Date() };
        if (input.name !== undefined) {
            patch.name = input.name;
        }
        if (input.signaturePolicy !== undefined) {
            patch.signaturePolicy = input.signaturePolicy;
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
    await requireProjectRole(userId, organizationId, projectId, "editor", db);

    try {
        await db.transaction(async (tx) => {
            await tx
                .select({ id: projects.id })
                .from(projects)
                .where(eq(projects.id, projectId))
                .for("update")
                .limit(1);

            const [channel] = await tx
                .select()
                .from(channels)
                .where(and(eq(channels.projectId, projectId), eq(channels.id, channelId)))
                .for("update")
                .limit(1);

            if (!channel) {
                throw ApiError.notFound("CHANNEL_NOT_FOUND", "频道不存在");
            }
            if (channel.currentDeploymentId) {
                throw ApiError.conflict("CHANNEL_DEPLOYED", "频道已有部署，不能删除");
            }
            const remaining = await tx
                .select({ id: channels.id })
                .from(channels)
                .where(eq(channels.projectId, projectId));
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
            throw ApiError.conflict("CHANNEL_DEPLOYED", "频道已有部署历史，不能删除");
        }
        throw error;
    }
}
