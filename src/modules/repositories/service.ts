import { invalidateChannelRepoCache } from "@/infrastructure/cache/public-cache";
import { getDb } from "@/infrastructure/db";
import { isUniqueViolation } from "@/infrastructure/db/errors";
import {
    channelRepoMemberships,
    channelRepoPointers,
    channels,
    organizations,
    projectRepoConfigs,
    projects,
    projectTargets,
    releases,
    repoPackages,
    repoPublicationFiles,
    repoPublications,
    signingKeys,
} from "@/infrastructure/db/schema";
import type { RepoFormat } from "@/infrastructure/db/schema/enums";
import { ApiError } from "@/infrastructure/http/errors";
import { getMetrics } from "@/infrastructure/metrics";
import {
    verifyClearsignedInRelease,
    verifyDetachedOpenPgpSignature,
} from "@/infrastructure/signing/openpgp";
import { repoSnapshotFileKey, safeFileName } from "@/infrastructure/storage/keys";
import { getStorageBucket, putObject, readObjectBytes } from "@/infrastructure/storage/s3";
import { recordAudit, recordAuditSafe } from "@/modules/audit/service";
import { createJob } from "@/modules/jobs/service";
import { requireProjectRole } from "@/modules/projects/service";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { createHash } from "node:crypto";

import type {
    ChannelRepoMembershipDto,
    ChannelRepoPointerDto,
    ProjectRepoConfigDto,
    RepoPackageDto,
    RepoPublicationDto,
} from "./schemas";

type ConfigRow = typeof projectRepoConfigs.$inferSelect;
type PackageRow = typeof repoPackages.$inferSelect;
type PublicationRow = typeof repoPublications.$inferSelect;

function toConfigDto(row: ConfigRow): ProjectRepoConfigDto {
    return {
        id: row.id,
        projectId: row.projectId,
        format: row.format,
        enabled: row.enabled,
        allowedPackageNames: row.allowedPackageNames,
        aptOrigin: row.aptOrigin,
        aptLabel: row.aptLabel,
        aptComponent: row.aptComponent,
        aptValidUntilDays: row.aptValidUntilDays,
        rpmRequirePackageSig: row.rpmRequirePackageSig,
        retentionDays: row.retentionDays,
        maxVersionsPerChannel: row.maxVersionsPerChannel,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
    };
}

function toPackageDto(row: PackageRow): RepoPackageDto {
    return {
        id: row.id,
        projectId: row.projectId,
        releaseId: row.releaseId,
        targetId: row.targetId,
        format: row.format,
        packageName: row.packageName ?? null,
        packageVersion: row.packageVersion ?? null,
        epoch: row.epoch ?? null,
        releaseTag: row.releaseTag ?? null,
        repoArch: row.repoArch as RepoPackageDto["repoArch"],
        fileName: row.fileName,
        sha256: row.declaredSha256,
        verifiedSha256: row.verifiedSha256 ?? null,
        size: row.declaredSize,
        verifiedSize: row.verifiedSize ?? null,
        controlMetadata: row.controlMetadata ?? null,
        rpmSigFingerprints: row.rpmSigFingerprints,
        state: row.state as RepoPackageDto["state"],
        errorCode: row.errorCode ?? null,
        deleteAfterAt: row.deleteAfterAt?.toISOString() ?? null,
        verifiedAt: row.verifiedAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
    };
}

function toPublicationDto(row: PublicationRow): RepoPublicationDto {
    return {
        id: row.id,
        channelId: row.channelId,
        format: row.format,
        repoArch: (
                      row.repoArch as "x86_64" | "aarch64" | null
                  ) ?? null,
        publicationSequence: row.publicationSequence,
        source: row.source as RepoPublicationDto["source"],
        state: row.state as RepoPublicationDto["state"],
        unsignedEntryKey: row.unsignedEntryKey ?? null,
        unsignedEntrySha256: row.unsignedEntrySha256 ?? null,
        signedEntryKey: row.signedEntryKey ?? null,
        detachedSigKey: row.detachedSigKey ?? null,
        signingKeyId: row.signingKeyId ?? null,
        validUntil: row.validUntil?.toISOString() ?? null,
        packageCount: row.packageCount,
        errorCode: row.errorCode ?? null,
        errorMessage: row.errorMessage ?? null,
        deleteAfterAt: row.deleteAfterAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
        verifiedAt: row.verifiedAt?.toISOString() ?? null,
        publishedAt: row.publishedAt?.toISOString() ?? null,
    };
}

function mapTargetToRepo(target: {
    platform: string;
    arch: string;
    packageFormat: string;
    delivery: string;
}): { format: RepoFormat; repoArch: "amd64" | "arm64" | "x86_64" | "aarch64" } {
    if (target.delivery !== "package_repo" || target.platform !== "linux") {
        throw ApiError.badRequest(
            "TARGET_NOT_PACKAGE_REPO",
            "仅支持 Linux package_repo (deb/rpm) 目标",
        );
    }
    if (target.packageFormat === "deb") {
        if (target.arch === "x64") {
            return { format: "apt", repoArch: "amd64" };
        }
        if (target.arch === "arm64") {
            return { format: "apt", repoArch: "arm64" };
        }
        throw ApiError.badRequest("TARGET_ARCH_UNSUPPORTED", "APT 目标仅支持 x64 或 arm64");
    }
    if (target.packageFormat === "rpm") {
        if (target.arch === "x64") {
            return { format: "rpm", repoArch: "x86_64" };
        }
        if (target.arch === "arm64") {
            return { format: "rpm", repoArch: "aarch64" };
        }
        throw ApiError.badRequest("TARGET_ARCH_UNSUPPORTED", "RPM 目标仅支持 x64 或 arm64");
    }
    throw ApiError.badRequest("TARGET_NOT_PACKAGE_REPO", "目标包格式必须是 deb 或 rpm");
}

async function invalidateRepoCacheForProject(
    projectId: string,
    channelId?: string,
): Promise<void> {
    const db = getDb();
    const [row] = await db
        .select({
            orgSlug: organizations.slug,
            projectSlug: projects.slug,
        })
        .from(projects)
        .innerJoin(organizations, eq(projects.organizationId, organizations.id))
        .where(eq(projects.id, projectId))
        .limit(1);
    if (!row) {
        return;
    }
    let channelSlug: string | undefined;
    if (channelId) {
        const [channel] = await db
            .select({ slug: channels.slug })
            .from(channels)
            .where(eq(channels.id, channelId))
            .limit(1);
        channelSlug = channel?.slug;
    }
    await invalidateChannelRepoCache({
        orgSlug: row.orgSlug,
        projectSlug: row.projectSlug,
        channelSlug,
    });
}

async function requireActiveRepoOpenPgpKeys(
    projectId: string,
    format: RepoFormat,
): Promise<
    Array<{
        keyId: string;
        fingerprint: string;
        publicKeyArmor: string;
        publicKeyDer: string;
    }>
> {
    const usage = format === "apt"
        ? "apt_repo"
        : "rpm_repo";
    const rows = await getDb()
        .select({
            keyId: signingKeys.keyId,
            fingerprint: signingKeys.fingerprint,
            publicKeyArmor: signingKeys.publicKeyArmor,
            publicKeyDer: signingKeys.publicKeyDer,
        })
        .from(signingKeys)
        .where(
            and(
                eq(signingKeys.projectId, projectId),
                eq(signingKeys.usage, usage),
                eq(signingKeys.state, "active"),
            ),
        )
        .orderBy(desc(signingKeys.createdAt));
    const keys = rows.filter(
        (
            row,
        ): row is {
            keyId: string;
            fingerprint: string;
            publicKeyArmor: string;
            publicKeyDer: string;
        } => typeof row.publicKeyArmor === "string" && row.publicKeyArmor.length > 0,
    );
    if (keys.length === 0) {
        throw ApiError.conflict(
            "SIGNING_KEYS_MISSING",
            `项目缺少有效的 ${usage} OpenPGP 签名公钥`,
        );
    }
    return keys;
}

export async function listRepoConfigs(
    userId: string,
    organizationId: string,
    projectId: string,
): Promise<ProjectRepoConfigDto[]> {
    await requireProjectRole(userId, organizationId, projectId, "viewer");
    const rows = await getDb()
        .select()
        .from(projectRepoConfigs)
        .where(eq(projectRepoConfigs.projectId, projectId))
        .orderBy(projectRepoConfigs.format);
    return rows.map(toConfigDto);
}

export async function upsertRepoConfig(
    userId: string,
    organizationId: string,
    projectId: string,
    format: RepoFormat,
    input: {
        enabled: boolean;
        allowedPackageNames: string[];
        aptOrigin?: string;
        aptLabel?: string;
        aptComponent?: string;
        aptValidUntilDays?: number;
        rpmRequirePackageSig?: boolean;
        retentionDays?: number;
        maxVersionsPerChannel?: number;
    },
    requestId: string | null,
): Promise<ProjectRepoConfigDto> {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "maintainer", db);
    const [project] = await db
        .select({ name: projects.name, slug: projects.slug })
        .from(projects)
        .where(and(eq(projects.organizationId, organizationId), eq(projects.id, projectId)))
        .limit(1);
    if (!project) {
        throw ApiError.notFound("PROJECT_NOT_FOUND", "项目不存在");
    }
    const dedupedNames = Array.from(new Set(input.allowedPackageNames));
    const now = new Date();
    const row = await db.transaction(async (tx) => {
        const [saved] = await tx
            .insert(projectRepoConfigs)
            .values({
                organizationId,
                projectId,
                format,
                enabled: input.enabled,
                allowedPackageNames: dedupedNames,
                aptOrigin: input.aptOrigin ?? project.slug,
                aptLabel: input.aptLabel ?? project.name,
                aptComponent: input.aptComponent ?? "main",
                aptValidUntilDays: input.aptValidUntilDays ?? 14,
                rpmRequirePackageSig: input.rpmRequirePackageSig ?? true,
                retentionDays: input.retentionDays ?? 30,
                maxVersionsPerChannel: input.maxVersionsPerChannel ?? 5,
            })
            .onConflictDoUpdate({
                target: [projectRepoConfigs.projectId, projectRepoConfigs.format],
                set: {
                    enabled: input.enabled,
                    allowedPackageNames: dedupedNames,
                    ...(
                        input.aptOrigin !== undefined
                            ? { aptOrigin: input.aptOrigin }
                            : {}
                    ),
                    ...(
                        input.aptLabel !== undefined
                            ? { aptLabel: input.aptLabel }
                            : {}
                    ),
                    ...(
                        input.aptComponent !== undefined
                            ? { aptComponent: input.aptComponent }
                            : {}
                    ),
                    ...(
                        input.aptValidUntilDays !== undefined
                            ? { aptValidUntilDays: input.aptValidUntilDays }
                            : {}
                    ),
                    ...(
                        input.rpmRequirePackageSig !== undefined
                            ? { rpmRequirePackageSig: input.rpmRequirePackageSig }
                            : {}
                    ),
                    ...(
                        input.retentionDays !== undefined
                            ? { retentionDays: input.retentionDays }
                            : {}
                    ),
                    ...(
                        input.maxVersionsPerChannel !== undefined
                            ? { maxVersionsPerChannel: input.maxVersionsPerChannel }
                            : {}
                    ),
                    updatedAt: now,
                },
            })
            .returning();
        if (!saved) {
            throw new Error("Failed to save repo config");
        }
        await recordAudit(tx, {
            organizationId,
            actorUserId: userId,
            action: "repo.config_updated",
            targetType: "project_repo_config",
            targetId: saved.id,
            metadata: {
                projectId,
                format,
                enabled: saved.enabled,
                allowedPackageNames: saved.allowedPackageNames,
            },
            requestId,
        });
        return saved;
    });
    await invalidateRepoCacheForProject(projectId);
    return toConfigDto(row);
}

export async function listRepoPackages(
    userId: string,
    organizationId: string,
    projectId: string,
    format?: RepoFormat,
): Promise<RepoPackageDto[]> {
    await requireProjectRole(userId, organizationId, projectId, "viewer");
    const rows = await getDb()
        .select()
        .from(repoPackages)
        .where(
            and(
                eq(repoPackages.projectId, projectId),
                ...(
                    format
                        ? [eq(repoPackages.format, format)]
                        : []
                ),
            ),
        )
        .orderBy(desc(repoPackages.createdAt));
    return rows.map(toPackageDto);
}

export async function createRepoPackage(
    userId: string,
    organizationId: string,
    projectId: string,
    input: {
        releaseId: string;
        targetId: string;
        fileName: string;
        size: number;
        sha256: string;
    },
    requestId: string | null,
): Promise<RepoPackageDto> {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "editor", db);
    const [release] = await db
        .select({ id: releases.id })
        .from(releases)
        .where(and(eq(releases.projectId, projectId), eq(releases.id, input.releaseId)))
        .limit(1);
    if (!release) {
        throw ApiError.notFound("RELEASE_NOT_FOUND", "版本不存在");
    }
    const [target] = await db
        .select()
        .from(projectTargets)
        .where(and(eq(projectTargets.projectId, projectId), eq(projectTargets.id, input.targetId)))
        .limit(1);
    if (!target) {
        throw ApiError.notFound("TARGET_NOT_FOUND", "目标不存在");
    }
    const mapped = mapTargetToRepo(target);

    const [config] = await db
        .select()
        .from(projectRepoConfigs)
        .where(
            and(
                eq(projectRepoConfigs.projectId, projectId),
                eq(projectRepoConfigs.format, mapped.format),
            ),
        )
        .limit(1);
    if (!config || !config.enabled) {
        throw ApiError.conflict(
            "REPO_NOT_CONFIGURED",
            `项目尚未配置或启用 ${mapped.format.toUpperCase()} 仓库`,
        );
    }

    const sanitizedName = safeFileName(input.fileName);
    const expectedExt = mapped.format === "apt"
        ? ".deb"
        : ".rpm";
    if (!sanitizedName.toLowerCase().endsWith(expectedExt)) {
        throw ApiError.badRequest(
            "REPO_PACKAGE_FORMAT_INVALID",
            `文件名必须以 ${expectedExt} 结尾`,
        );
    }

    try {
        const created = await db.transaction(async (tx) => {
            const [row] = await tx
                .insert(repoPackages)
                .values({
                    organizationId,
                    projectId,
                    releaseId: input.releaseId,
                    targetId: input.targetId,
                    format: mapped.format,
                    repoArch: mapped.repoArch,
                    fileName: sanitizedName,
                    declaredSha256: input.sha256,
                    declaredSize: input.size,
                    createdBy: userId,
                })
                .returning();
            if (!row) {
                throw new Error("Failed to create repo package");
            }
            await recordAudit(tx, {
                organizationId,
                actorUserId: userId,
                action: "repo_package.declared",
                targetType: "repo_package",
                targetId: row.id,
                metadata: {
                    projectId,
                    releaseId: input.releaseId,
                    targetId: input.targetId,
                    format: mapped.format,
                    repoArch: mapped.repoArch,
                    fileName: sanitizedName,
                },
                requestId,
            });
            return row;
        });
        return toPackageDto(created);
    } catch (error) {
        if (isUniqueViolation(error)) {
            throw ApiError.conflict(
                "REPO_PACKAGE_EXISTS",
                "该版本与目标已经声明过软件仓库包",
            );
        }
        throw error;
    }
}

export async function retireRepoPackage(
    userId: string,
    organizationId: string,
    projectId: string,
    repoPackageId: string,
    requestId: string | null,
): Promise<RepoPackageDto> {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "maintainer", db);
    const updated = await db.transaction(async (tx) => {
        const [pkg] = await tx
            .select()
            .from(repoPackages)
            .where(and(eq(repoPackages.projectId, projectId), eq(repoPackages.id, repoPackageId)))
            .for("update")
            .limit(1);
        if (!pkg) {
            throw ApiError.notFound("REPO_PACKAGE_NOT_FOUND", "仓库软件包不存在");
        }
        if (pkg.state !== "verified" && pkg.state !== "retired") {
            throw ApiError.conflict(
                "REPO_PACKAGE_NOT_RETIRABLE",
                "只有已验证的软件包可以退役",
            );
        }
        const activeRefs = await tx
            .select({ id: channelRepoMemberships.id })
            .from(channelRepoMemberships)
            .where(
                and(
                    eq(channelRepoMemberships.repoPackageId, repoPackageId),
                    isNull(channelRepoMemberships.removedAt),
                ),
            )
            .limit(1);
        if (activeRefs.length > 0) {
            throw ApiError.conflict(
                "REPO_PACKAGE_IN_USE",
                "软件包仍在某个频道中启用，请先从频道移除并重新发布快照",
            );
        }
        if (pkg.state === "retired") {
            return pkg;
        }
        const [config] = await tx
            .select({ retentionDays: projectRepoConfigs.retentionDays })
            .from(projectRepoConfigs)
            .where(
                and(
                    eq(projectRepoConfigs.projectId, projectId),
                    eq(projectRepoConfigs.format, pkg.format),
                ),
            )
            .limit(1);
        const retentionDays = config?.retentionDays ?? 30;
        const now = new Date();
        const deleteAfterAt = new Date(now.getTime() + retentionDays * 86_400_000);
        const [row] = await tx
            .update(repoPackages)
            .set({
                state: "retired",
                deleteAfterAt,
                updatedAt: now,
            })
            .where(eq(repoPackages.id, repoPackageId))
            .returning();
        if (!row) {
            throw new Error("Failed to retire repo package");
        }
        await recordAudit(tx, {
            organizationId,
            actorUserId: userId,
            action: "repo_package.retired",
            targetType: "repo_package",
            targetId: repoPackageId,
            metadata: { projectId, deleteAfterAt: deleteAfterAt.toISOString() },
            requestId,
        });
        return row;
    });
    return toPackageDto(updated);
}

export async function listChannelRepoPackages(
    userId: string,
    organizationId: string,
    projectId: string,
    channelId: string,
    format?: RepoFormat,
): Promise<ChannelRepoMembershipDto[]> {
    await requireProjectRole(userId, organizationId, projectId, "viewer");
    const [channel] = await getDb()
        .select({ id: channels.id })
        .from(channels)
        .where(and(eq(channels.projectId, projectId), eq(channels.id, channelId)))
        .limit(1);
    if (!channel) {
        throw ApiError.notFound("CHANNEL_NOT_FOUND", "频道不存在");
    }
    const rows = await getDb()
        .select({ membership: channelRepoMemberships, pkg: repoPackages })
        .from(channelRepoMemberships)
        .innerJoin(repoPackages, eq(channelRepoMemberships.repoPackageId, repoPackages.id))
        .where(
            and(
                eq(channelRepoMemberships.channelId, channelId),
                isNull(channelRepoMemberships.removedAt),
                ...(
                    format
                        ? [eq(channelRepoMemberships.format, format)]
                        : []
                ),
            ),
        )
        .orderBy(desc(channelRepoMemberships.addedAt));
    return rows.map(({ membership, pkg }) => (
        {
            id: membership.id,
            channelId: membership.channelId,
            format: membership.format,
            repoPackageId: membership.repoPackageId,
            package: toPackageDto(pkg),
            addedAt: membership.addedAt.toISOString(),
            removedAt: membership.removedAt?.toISOString() ?? null,
        }
    ));
}

export async function addChannelRepoPackage(
    userId: string,
    organizationId: string,
    projectId: string,
    channelId: string,
    repoPackageId: string,
    requestId: string | null,
) {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "maintainer", db);
    return db.transaction(async (tx) => {
        const [channel] = await tx
            .select()
            .from(channels)
            .where(and(eq(channels.projectId, projectId), eq(channels.id, channelId)))
            .for("update")
            .limit(1);
        if (!channel) {
            throw ApiError.notFound("CHANNEL_NOT_FOUND", "频道不存在");
        }
        const [pkg] = await tx
            .select()
            .from(repoPackages)
            .where(and(eq(repoPackages.projectId, projectId), eq(repoPackages.id, repoPackageId)))
            .limit(1);
        if (!pkg) {
            throw ApiError.notFound("REPO_PACKAGE_NOT_FOUND", "仓库软件包不存在");
        }
        if (pkg.state !== "verified") {
            throw ApiError.conflict("REPO_PACKAGE_NOT_VERIFIED", "软件包尚未验证，不能加入频道");
        }
        const [config] = await tx
            .select()
            .from(projectRepoConfigs)
            .where(
                and(
                    eq(projectRepoConfigs.projectId, projectId),
                    eq(projectRepoConfigs.format, pkg.format),
                ),
            )
            .limit(1);
        if (!config || !config.enabled) {
            throw ApiError.conflict("REPO_NOT_CONFIGURED", "仓库配置未启用");
        }
        await requireActiveRepoOpenPgpKeys(projectId, pkg.format);

        const [existing] = await tx
            .select()
            .from(channelRepoMemberships)
            .where(
                and(
                    eq(channelRepoMemberships.channelId, channelId),
                    eq(channelRepoMemberships.format, pkg.format),
                    eq(channelRepoMemberships.repoPackageId, repoPackageId),
                    isNull(channelRepoMemberships.removedAt),
                ),
            )
            .limit(1);

        let membership = existing;
        const now = new Date();
        if (!membership) {
            const [inserted] = await tx
                .insert(channelRepoMemberships)
                .values({
                    organizationId,
                    projectId,
                    channelId,
                    format: pkg.format,
                    repoPackageId,
                    addedBy: userId,
                    addedAt: now,
                })
                .returning();
            if (!inserted) {
                throw new Error("Failed to insert channel repo membership");
            }
            membership = inserted;
        }

        // Enforce maxVersionsPerChannel per (packageName, repoArch) within this channel & format
        if (pkg.packageName) {
            const samePkgMemberships = await tx
                .select({
                    id: channelRepoMemberships.id,
                    addedAt: channelRepoMemberships.addedAt,
                })
                .from(channelRepoMemberships)
                .innerJoin(repoPackages, eq(channelRepoMemberships.repoPackageId, repoPackages.id))
                .where(
                    and(
                        eq(channelRepoMemberships.channelId, channelId),
                        eq(channelRepoMemberships.format, pkg.format),
                        eq(repoPackages.packageName, pkg.packageName),
                        eq(repoPackages.repoArch, pkg.repoArch),
                        isNull(channelRepoMemberships.removedAt),
                    ),
                )
                .orderBy(desc(channelRepoMemberships.addedAt), desc(channelRepoMemberships.id));
            if (samePkgMemberships.length > config.maxVersionsPerChannel) {
                const overflowIds = samePkgMemberships
                    .slice(config.maxVersionsPerChannel)
                    .map((item) => item.id);
                await tx
                    .update(channelRepoMemberships)
                    .set({ removedAt: now })
                    .where(inArray(channelRepoMemberships.id, overflowIds));
            }
        }

        const repoArch =
            pkg.format === "rpm"
                ? (
                    pkg.repoArch as "x86_64" | "aarch64"
                )
                : null;
        const job = await createJob(tx, {
            organizationId,
            projectId,
            kind: "build_repo_snapshot",
            createdBy: userId,
            payload: {
                channelId,
                format: pkg.format,
                repoArch,
                source: "release",
            },
        });

        await recordAudit(tx, {
            organizationId,
            actorUserId: userId,
            action: "repo_channel.package_added",
            targetType: "channel_repo_membership",
            targetId: membership.id,
            metadata: {
                projectId,
                channelId,
                repoPackageId,
                format: pkg.format,
                repoArch,
                jobId: job.id,
            },
            requestId,
        });

        return {
            membership: {
                id: membership.id,
                channelId: membership.channelId,
                format: membership.format,
                repoPackageId: membership.repoPackageId,
                package: toPackageDto(pkg),
                addedAt: membership.addedAt.toISOString(),
                removedAt: membership.removedAt?.toISOString() ?? null,
            },
            job,
        };
    });
}

export async function removeChannelRepoPackage(
    userId: string,
    organizationId: string,
    projectId: string,
    channelId: string,
    repoPackageId: string,
    requestId: string | null,
) {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "maintainer", db);
    return db.transaction(async (tx) => {
        const [channel] = await tx
            .select()
            .from(channels)
            .where(and(eq(channels.projectId, projectId), eq(channels.id, channelId)))
            .for("update")
            .limit(1);
        if (!channel) {
            throw ApiError.notFound("CHANNEL_NOT_FOUND", "频道不存在");
        }
        const [row] = await tx
            .select({ membership: channelRepoMemberships, pkg: repoPackages })
            .from(channelRepoMemberships)
            .innerJoin(repoPackages, eq(channelRepoMemberships.repoPackageId, repoPackages.id))
            .where(
                and(
                    eq(channelRepoMemberships.channelId, channelId),
                    eq(channelRepoMemberships.repoPackageId, repoPackageId),
                    isNull(channelRepoMemberships.removedAt),
                ),
            )
            .limit(1);
        if (!row) {
            throw ApiError.notFound("REPO_MEMBERSHIP_NOT_FOUND", "频道中不存在该软件包");
        }
        await requireActiveRepoOpenPgpKeys(projectId, row.pkg.format);

        const now = new Date();
        await tx
            .update(channelRepoMemberships)
            .set({ removedAt: now })
            .where(eq(channelRepoMemberships.id, row.membership.id));

        const repoArch =
            row.pkg.format === "rpm"
                ? (
                    row.pkg.repoArch as "x86_64" | "aarch64"
                )
                : null;
        const job = await createJob(tx, {
            organizationId,
            projectId,
            kind: "build_repo_snapshot",
            createdBy: userId,
            payload: {
                channelId,
                format: row.pkg.format,
                repoArch,
                source: "withdrawal",
            },
        });

        await recordAudit(tx, {
            organizationId,
            actorUserId: userId,
            action: "repo_channel.package_removed",
            targetType: "channel_repo_membership",
            targetId: row.membership.id,
            metadata: {
                projectId,
                channelId,
                repoPackageId,
                format: row.pkg.format,
                repoArch,
                jobId: job.id,
            },
            requestId,
        });
        return job;
    });
}

export async function triggerRepoSnapshotBuild(
    userId: string,
    organizationId: string,
    projectId: string,
    channelId: string,
    input: {
        format: RepoFormat;
        repoArch?: "x86_64" | "aarch64";
        source: "rebuild" | "renewal";
    },
    requestId: string | null,
) {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "maintainer", db);
    const [channel] = await db
        .select()
        .from(channels)
        .where(and(eq(channels.projectId, projectId), eq(channels.id, channelId)))
        .limit(1);
    if (!channel) {
        throw ApiError.notFound("CHANNEL_NOT_FOUND", "频道不存在");
    }
    const [config] = await db
        .select()
        .from(projectRepoConfigs)
        .where(
            and(
                eq(projectRepoConfigs.projectId, projectId),
                eq(projectRepoConfigs.format, input.format),
            ),
        )
        .limit(1);
    if (!config || !config.enabled) {
        throw ApiError.conflict("REPO_NOT_CONFIGURED", "仓库配置未启用");
    }
    await requireActiveRepoOpenPgpKeys(projectId, input.format);

    const arches: Array<"x86_64" | "aarch64" | null> =
        input.format === "apt"
            ? [null]
            : input.repoArch
                ? [input.repoArch]
                : ["x86_64", "aarch64"];

    return db.transaction(async (tx) => {
        const jobsList = [];
        for (const repoArch of arches) {
            const job = await createJob(tx, {
                organizationId,
                projectId,
                kind: "build_repo_snapshot",
                createdBy: userId,
                payload: {
                    channelId,
                    format: input.format,
                    repoArch,
                    source: input.source,
                },
            });
            jobsList.push(job);
        }
        await recordAudit(tx, {
            organizationId,
            actorUserId: userId,
            action: "repo_snapshot.build_requested",
            targetType: "channel",
            targetId: channelId,
            metadata: {
                projectId,
                format: input.format,
                arches,
                source: input.source,
                jobIds: jobsList.map((j) => j.id),
            },
            requestId,
        });
        return jobsList;
    });
}

export async function listRepoPublications(
    userId: string,
    organizationId: string,
    projectId: string,
    filters?: { format?: RepoFormat; channelId?: string },
): Promise<RepoPublicationDto[]> {
    await requireProjectRole(userId, organizationId, projectId, "viewer");
    const rows = await getDb()
        .select()
        .from(repoPublications)
        .where(
            and(
                eq(repoPublications.projectId, projectId),
                ...(
                    filters?.format
                        ? [eq(repoPublications.format, filters.format)]
                        : []
                ),
                ...(
                    filters?.channelId
                        ? [eq(repoPublications.channelId, filters.channelId)]
                        : []
                ),
            ),
        )
        .orderBy(desc(repoPublications.createdAt), desc(repoPublications.publicationSequence));
    return rows.map(toPublicationDto);
}

export async function getRepoPublication(
    userId: string,
    organizationId: string,
    projectId: string,
    publicationId: string,
): Promise<RepoPublicationDto> {
    await requireProjectRole(userId, organizationId, projectId, "viewer");
    const [row] = await getDb()
        .select()
        .from(repoPublications)
        .where(
            and(
                eq(repoPublications.projectId, projectId),
                eq(repoPublications.id, publicationId),
            ),
        )
        .limit(1);
    if (!row) {
        throw ApiError.notFound("PUBLICATION_NOT_FOUND", "仓库快照出版物不存在");
    }
    return toPublicationDto(row);
}

export async function getRepoPublicationUnsignedContent(
    userId: string,
    organizationId: string,
    projectId: string,
    publicationId: string,
): Promise<{ bytes: Uint8Array; contentType: string; sha256: string; format: RepoFormat }> {
    await requireProjectRole(userId, organizationId, projectId, "viewer");
    const [publication] = await getDb()
        .select()
        .from(repoPublications)
        .where(
            and(
                eq(repoPublications.projectId, projectId),
                eq(repoPublications.id, publicationId),
            ),
        )
        .limit(1);
    if (!publication) {
        throw ApiError.notFound("PUBLICATION_NOT_FOUND", "仓库快照出版物不存在");
    }
    if (!publication.unsignedEntryKey || !publication.unsignedEntrySha256) {
        throw ApiError.conflict("PUBLICATION_NOT_SIGNABLE", "快照尚未生成待签入口文件");
    }
    const bytes = await readObjectBytes({
        bucket: getStorageBucket(),
        key: publication.unsignedEntryKey,
    });
    return {
        bytes,
        contentType:
            publication.format === "apt"
                ? "text/plain; charset=utf-8"
                : "application/xml; charset=utf-8",
        sha256: publication.unsignedEntrySha256,
        format: publication.format,
    };
}

export async function submitRepoSignatures(
    userId: string,
    organizationId: string,
    projectId: string,
    publicationId: string,
    input: {
        inRelease?: string;
        releaseGpg?: string;
        ascSignature?: string;
    },
    requestId: string | null,
): Promise<RepoPublicationDto> {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "maintainer", db);
    const [publication] = await db
        .select()
        .from(repoPublications)
        .where(
            and(
                eq(repoPublications.projectId, projectId),
                eq(repoPublications.id, publicationId),
            ),
        )
        .limit(1);
    if (!publication) {
        throw ApiError.notFound("PUBLICATION_NOT_FOUND", "仓库快照出版物不存在");
    }
    if (publication.state === "verified") {
        return toPublicationDto(publication);
    }
    if (publication.state !== "awaiting_signature") {
        throw ApiError.conflict("PUBLICATION_NOT_SIGNABLE", "当前快照状态不可提交签名");
    }
    if (publication.validUntil && publication.validUntil <= new Date()) {
        throw ApiError.conflict("REPO_SNAPSHOT_EXPIRED", "当前快照已过期，请重新生成快照");
    }
    if (!publication.unsignedEntryKey || !publication.unsignedEntrySha256) {
        throw ApiError.conflict("PUBLICATION_NOT_SIGNABLE", "快照缺少待签入口文件");
    }

    const [channel] = await db
        .select({ slug: channels.slug })
        .from(channels)
        .where(eq(channels.id, publication.channelId))
        .limit(1);
    if (!channel) {
        throw ApiError.notFound("CHANNEL_NOT_FOUND", "频道不存在");
    }
    const [config] = await db
        .select()
        .from(projectRepoConfigs)
        .where(
            and(
                eq(projectRepoConfigs.projectId, projectId),
                eq(projectRepoConfigs.format, publication.format),
            ),
        )
        .limit(1);
    const retentionDays = config?.retentionDays ?? 30;

    const unsignedBytes = await readObjectBytes({
        bucket: getStorageBucket(),
        key: publication.unsignedEntryKey,
    });
    const actualSha256 = createHash("sha256").update(unsignedBytes).digest("hex");
    if (actualSha256 !== publication.unsignedEntrySha256) {
        throw ApiError.conflict("REPO_ENTRY_INTEGRITY_MISMATCH", "待签入口文件哈希不一致");
    }

    const activeKeys = await requireActiveRepoOpenPgpKeys(projectId, publication.format);
    const certificates = activeKeys.map((key) => (
        {
            keyId: key.keyId,
            binaryBase64: key.publicKeyDer,
        }
    ));
    const metrics = getMetrics();
    const schemeForMetric = publication.format === "apt"
        ? "apt_repo"
        : "rpm_repo";

    let signerFingerprint: string;
    const uploadedFiles: Array<{
        logicalPath: string;
        objectKey: string;
        sha256: string;
        size: number;
        contentType: string;
        isImmutable: boolean;
    }> = [];
    let signedEntryKey: string | null = null;
    let detachedSigKey: string | null = null;

    if (publication.format === "apt") {
        if (!input.inRelease || !input.releaseGpg) {
            throw ApiError.badRequest(
                "SIGNATURE_REQUIRED",
                "APT 仓库必须同时提交 InRelease 与 Release.gpg",
            );
        }
        try {
            const inReleaseRes = await verifyClearsignedInRelease({
                inReleaseBytes: Buffer.from(input.inRelease, "utf8"),
                expectedReleaseBytes: unsignedBytes,
                certificates,
            });
            if (!inReleaseRes.valid || !inReleaseRes.matchedCertificateFingerprint) {
                throw new Error(
                    inReleaseRes.reason ?? "InRelease 清签名校验失败",
                );
            }
            const releaseGpgRes = await verifyDetachedOpenPgpSignature({
                dataBytes: unsignedBytes,
                signatureBytes: Buffer.from(input.releaseGpg, "utf8"),
                certificates,
            });
            if (!releaseGpgRes.valid || !releaseGpgRes.matchedCertificateFingerprint) {
                throw new Error(
                    releaseGpgRes.reason ?? "Release.gpg 分离签名校验失败",
                );
            }
            if (
                inReleaseRes.matchedCertificateFingerprint
                !== releaseGpgRes.matchedCertificateFingerprint
            ) {
                throw new Error("InRelease 与 Release.gpg 必须由同一有效公钥签名");
            }
            signerFingerprint = inReleaseRes.matchedCertificateFingerprint;
            metrics.signatureVerificationsTotal.inc({ scheme: schemeForMetric, outcome: "valid" });
        } catch (error) {
            metrics.signatureVerificationsTotal.inc({
                scheme: schemeForMetric,
                outcome: "invalid",
            });
            await recordAuditSafe(db, {
                organizationId,
                actorUserId: userId,
                action: "repo.signature_verification_failed",
                targetType: "repo_publication",
                targetId: publicationId,
                metadata: {
                    projectId,
                    format: "apt",
                    reason: error instanceof Error
                        ? error.message
                        : String(error),
                },
                requestId,
            });
            throw ApiError.badRequest(
                "SIGNATURE_INVALID",
                error instanceof Error
                    ? error.message
                    : "APT OpenPGP 签名无效",
            );
        }

        const inReleaseBuf = Buffer.from(input.inRelease, "utf8");
        const inReleaseLogical = `dists/${channel.slug}/InRelease`;
        const inReleaseKey = repoSnapshotFileKey({
            projectId,
            publicationId,
            logicalPath: inReleaseLogical,
        });
        await putObject({
            key: inReleaseKey,
            body: inReleaseBuf,
            contentType: "text/plain; charset=utf-8",
            cacheControl: "no-cache",
        });

        const releaseGpgBuf = Buffer.from(input.releaseGpg, "utf8");
        const releaseGpgLogical = `dists/${channel.slug}/Release.gpg`;
        const releaseGpgKey = repoSnapshotFileKey({
            projectId,
            publicationId,
            logicalPath: releaseGpgLogical,
        });
        await putObject({
            key: releaseGpgKey,
            body: releaseGpgBuf,
            contentType: "application/pgp-signature",
            cacheControl: "no-cache",
        });

        signedEntryKey = inReleaseKey;
        detachedSigKey = releaseGpgKey;
        uploadedFiles.push(
            {
                logicalPath: inReleaseLogical,
                objectKey: inReleaseKey,
                sha256: createHash("sha256").update(inReleaseBuf).digest("hex"),
                size: inReleaseBuf.length,
                contentType: "text/plain; charset=utf-8",
                isImmutable: false,
            },
            {
                logicalPath: releaseGpgLogical,
                objectKey: releaseGpgKey,
                sha256: createHash("sha256").update(releaseGpgBuf).digest("hex"),
                size: releaseGpgBuf.length,
                contentType: "application/pgp-signature",
                isImmutable: false,
            },
        );
    } else {
        if (!input.ascSignature) {
            throw ApiError.badRequest(
                "SIGNATURE_REQUIRED",
                "RPM 仓库必须提交 repomd.xml.asc 分离签名",
            );
        }
        try {
            const verifyRes = await verifyDetachedOpenPgpSignature({
                dataBytes: unsignedBytes,
                signatureBytes: Buffer.from(input.ascSignature, "utf8"),
                certificates,
            });
            if (!verifyRes.valid || !verifyRes.matchedCertificateFingerprint) {
                throw new Error(verifyRes.reason ?? "repomd.xml.asc 分离签名校验失败");
            }
            signerFingerprint = verifyRes.matchedCertificateFingerprint;
            metrics.signatureVerificationsTotal.inc({ scheme: schemeForMetric, outcome: "valid" });
        } catch (error) {
            metrics.signatureVerificationsTotal.inc({
                scheme: schemeForMetric,
                outcome: "invalid",
            });
            await recordAuditSafe(db, {
                organizationId,
                actorUserId: userId,
                action: "repo.signature_verification_failed",
                targetType: "repo_publication",
                targetId: publicationId,
                metadata: {
                    projectId,
                    format: "rpm",
                    reason: error instanceof Error
                        ? error.message
                        : String(error),
                },
                requestId,
            });
            throw ApiError.badRequest(
                "SIGNATURE_INVALID",
                error instanceof Error
                    ? error.message
                    : "RPM repomd.xml.asc 签名无效",
            );
        }

        const ascBuf = Buffer.from(input.ascSignature, "utf8");
        const ascLogical = "repodata/repomd.xml.asc";
        const ascKey = repoSnapshotFileKey({
            projectId,
            publicationId,
            logicalPath: ascLogical,
        });
        await putObject({
            key: ascKey,
            body: ascBuf,
            contentType: "application/pgp-signature",
            cacheControl: "no-cache",
        });

        signedEntryKey = publication.unsignedEntryKey;
        detachedSigKey = ascKey;
        uploadedFiles.push({
            logicalPath: ascLogical,
            objectKey: ascKey,
            sha256: createHash("sha256").update(ascBuf).digest("hex"),
            size: ascBuf.length,
            contentType: "application/pgp-signature",
            isImmutable: false,
        });
    }

    const matchedKey = activeKeys.find(
        (k) => k.fingerprint.toLowerCase() === signerFingerprint.toLowerCase(),
    );
    const repoArchKey = publication.format === "apt"
        ? "__all__"
        : publication.repoArch!;
    const now = new Date();
    const supersedeDeleteAfterAt = new Date(now.getTime() + retentionDays * 86_400_000);

    const saved = await db.transaction(async (tx) => {
        const [lockedChannel] = await tx
            .select({ id: channels.id })
            .from(channels)
            .where(eq(channels.id, publication.channelId))
            .for("update")
            .limit(1);
        if (!lockedChannel) {
            throw ApiError.notFound("CHANNEL_NOT_FOUND", "频道不存在");
        }
        const [lockedPub] = await tx
            .select()
            .from(repoPublications)
            .where(eq(repoPublications.id, publicationId))
            .for("update")
            .limit(1);
        if (!lockedPub) {
            throw ApiError.notFound("PUBLICATION_NOT_FOUND", "仓库快照出版物不存在");
        }
        if (lockedPub.state === "verified") {
            return lockedPub;
        }
        if (lockedPub.state !== "awaiting_signature") {
            throw ApiError.conflict("PUBLICATION_NOT_SIGNABLE", "当前快照状态不可提交签名");
        }

        for (const file of uploadedFiles) {
            await tx
                .insert(repoPublicationFiles)
                .values({
                    publicationId,
                    logicalPath: file.logicalPath,
                    objectKey: file.objectKey,
                    sha256: file.sha256,
                    size: file.size,
                    contentType: file.contentType,
                    isImmutable: file.isImmutable,
                })
                .onConflictDoUpdate({
                    target: [repoPublicationFiles.publicationId, repoPublicationFiles.logicalPath],
                    set: {
                        objectKey: file.objectKey,
                        sha256: file.sha256,
                        size: file.size,
                        contentType: file.contentType,
                        isImmutable: file.isImmutable,
                    },
                });
        }

        const [updatedPub] = await tx
            .update(repoPublications)
            .set({
                state: "verified",
                signedEntryKey,
                detachedSigKey,
                signingKeyId: matchedKey?.keyId ?? signerFingerprint,
                verifiedAt: now,
                publishedAt: now,
            })
            .where(eq(repoPublications.id, publicationId))
            .returning();
        if (!updatedPub) {
            throw new Error("Failed to update repo publication");
        }

        const [existingPointer] = await tx
            .select()
            .from(channelRepoPointers)
            .where(
                and(
                    eq(channelRepoPointers.channelId, publication.channelId),
                    eq(channelRepoPointers.format, publication.format),
                    eq(channelRepoPointers.repoArchKey, repoArchKey),
                ),
            )
            .for("update")
            .limit(1);

        if (existingPointer && existingPointer.publicationId !== publicationId) {
            await tx
                .update(repoPublications)
                .set({
                    state: "superseded",
                    deleteAfterAt: supersedeDeleteAfterAt,
                })
                .where(eq(repoPublications.id, existingPointer.publicationId));
        }

        await tx
            .insert(channelRepoPointers)
            .values({
                channelId: publication.channelId,
                format: publication.format,
                repoArchKey,
                publicationId,
                revision: 1,
                updatedAt: now,
            })
            .onConflictDoUpdate({
                target: [
                    channelRepoPointers.channelId,
                    channelRepoPointers.format,
                    channelRepoPointers.repoArchKey,
                ],
                set: {
                    publicationId,
                    revision: sql`${channelRepoPointers.revision}
                    + 1`,
                    updatedAt: now,
                },
            });

        await tx
            .update(channels)
            .set({
                revision: sql`${channels.revision}
                + 1`,
                updatedAt: now,
            })
            .where(eq(channels.id, publication.channelId));

        await recordAudit(tx, {
            organizationId,
            actorUserId: userId,
            action: "repo.publication_activated",
            targetType: "repo_publication",
            targetId: publicationId,
            metadata: {
                projectId,
                channelId: publication.channelId,
                format: publication.format,
                repoArch: publication.repoArch,
                signingKeyId: updatedPub.signingKeyId,
                previousPublicationId: existingPointer?.publicationId ?? null,
            },
            requestId,
        });

        return updatedPub;
    });

    await invalidateRepoCacheForProject(projectId, publication.channelId);
    return toPublicationDto(saved);
}

export async function listChannelRepoPointers(
    userId: string,
    organizationId: string,
    projectId: string,
    channelId: string,
): Promise<ChannelRepoPointerDto[]> {
    await requireProjectRole(userId, organizationId, projectId, "viewer");
    const [channel] = await getDb()
        .select({ id: channels.id })
        .from(channels)
        .where(and(eq(channels.projectId, projectId), eq(channels.id, channelId)))
        .limit(1);
    if (!channel) {
        throw ApiError.notFound("CHANNEL_NOT_FOUND", "频道不存在");
    }
    const rows = await getDb()
        .select({ pointer: channelRepoPointers, publication: repoPublications })
        .from(channelRepoPointers)
        .innerJoin(repoPublications, eq(channelRepoPointers.publicationId, repoPublications.id))
        .where(eq(channelRepoPointers.channelId, channelId))
        .orderBy(channelRepoPointers.format, channelRepoPointers.repoArchKey);
    return rows.map(({ pointer, publication }) => (
        {
            channelId: pointer.channelId,
            format: pointer.format,
            repoArchKey: pointer.repoArchKey,
            publicationId: pointer.publicationId,
            revision: pointer.revision,
            updatedAt: pointer.updatedAt.toISOString(),
            publication: toPublicationDto(publication),
        }
    ));
}
