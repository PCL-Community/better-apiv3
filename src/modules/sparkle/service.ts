import { invalidateChannelSparkleCache } from "@/infrastructure/cache/public-cache";
import { getDb } from "@/infrastructure/db";
import {
    artifacts,
    channels,
    channelSparklePointers,
    deployments,
    objectMirrorStates,
    organizations,
    projects,
    projectSparkleConfigs,
    projectTargets,
    releaseNotes,
    releases,
    signingKeys,
    sparkleArtifactMetadata,
    sparklePublications,
    sparkleSignatures,
    storageMirrors,
} from "@/infrastructure/db/schema";
import { getEnv } from "@/infrastructure/env";
import { ApiError } from "@/infrastructure/http/errors";
import { getMetrics } from "@/infrastructure/metrics";
import { type ManifestScheme, verifyManifestSignature } from "@/infrastructure/signing/manifest";
import {
    publicObjectUrl,
    sparklePublicationKey,
    sparkleSignatureKey,
} from "@/infrastructure/storage/keys";
import {
    getPublicBaseUrl,
    getStorageBucket,
    putObject,
    readObjectBytes,
} from "@/infrastructure/storage/s3";
import { recordAudit, recordAuditSafe } from "@/modules/audit/service";
import { createJob, toJobDto } from "@/modules/jobs/service";
import { requireProjectRole } from "@/modules/projects/service";
import { getActiveSigningKeys } from "@/modules/signing/service";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { createHash, randomUUID } from "node:crypto";

import type {
    SparkleArtifactMetadataDto,
    SparkleConfigDto,
    SparklePointerDto,
    SparklePublicationDto,
} from "./schemas";
import { buildSparklePauseAppcastXml, buildSparkleReleaseAppcastXml } from "./xml";

type SparkleConfigRow = typeof projectSparkleConfigs.$inferSelect;
type SparkleMetadataRow = typeof sparkleArtifactMetadata.$inferSelect;
type SparklePublicationRow = typeof sparklePublications.$inferSelect;

function toConfigDto(row: SparkleConfigRow): SparkleConfigDto {
    return {
        projectId: row.projectId,
        enabled: row.enabled,
        bundleIdentifier: row.bundleIdentifier,
        feedTitle: row.feedTitle,
        feedDescription: row.feedDescription,
        defaultMinMacosVersion: row.defaultMinMacosVersion,
        notesMode: row.notesMode as "inline_markdown" | "external_html",
        enclosureBaseUrl: row.enclosureBaseUrl ?? null,
        includeMirrorsExtension: row.includeMirrorsExtension,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
    };
}

function toMetadataDto(row: SparkleMetadataRow): SparkleArtifactMetadataDto {
    return {
        artifactId: row.artifactId,
        projectId: row.projectId,
        sparkleVersion: row.sparkleVersion,
        shortVersionString: row.shortVersionString,
        minMacosVersion: row.minMacosVersion ?? null,
        maxMacosVersion: row.maxMacosVersion ?? null,
        installationType: row.installationType as "application" | "package",
        criticalUpdate: row.criticalUpdate,
        phasedRolloutIntervalSeconds: row.phasedRolloutIntervalSeconds ?? null,
        appleTeamId: row.appleTeamId ?? null,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
    };
}

function toPublicationDto(row: SparklePublicationRow): SparklePublicationDto {
    return {
        id: row.id,
        channelId: row.channelId,
        targetId: row.targetId,
        releaseId: row.releaseId ?? null,
        deploymentId: row.deploymentId ?? null,
        kind: row.kind,
        deploymentSequence: row.deploymentSequence,
        publicationSequence: row.publicationSequence,
        objectKey: row.objectKey,
        sha256: row.sha256,
        signaturePolicy: row.signaturePolicySnapshot,
        expiresAt: row.expiresAt.toISOString(),
        state: row.state,
        renewedFromId: row.renewedFromId ?? null,
        createdAt: row.createdAt.toISOString(),
        verifiedAt: row.verifiedAt?.toISOString() ?? null,
        publishedAt: row.publishedAt?.toISOString() ?? null,
    };
}

async function invalidateSparkleCacheForProject(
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
    await invalidateChannelSparkleCache({
        orgSlug: row.orgSlug,
        projectSlug: row.projectSlug,
        channelSlug,
    });
}

async function requireActiveSparkleKeys(projectId: string) {
    const keys = await getActiveSigningKeys(projectId, "sparkle_feed");
    const mldsa = keys.find((key) => key.scheme === "ml-dsa-87");
    const rsa = keys.find((key) => key.scheme === "rsa-4096");
    if (!mldsa || !rsa) {
        throw ApiError.conflict(
            "SIGNING_KEYS_MISSING",
            "准备 Sparkle Feed 前必须为 sparkle_feed 用途的 ML-DSA-87 和 RSA-4096 各登记一把 active 公钥",
        );
    }
    return [
        { scheme: "ml-dsa-87" as const, keyId: mldsa.keyId },
        { scheme: "rsa-4096" as const, keyId: rsa.keyId },
    ];
}

export async function getSparkleConfig(
    userId: string,
    organizationId: string,
    projectId: string,
): Promise<SparkleConfigDto | null> {
    await requireProjectRole(userId, organizationId, projectId, "viewer");
    const [row] = await getDb()
        .select()
        .from(projectSparkleConfigs)
        .where(eq(projectSparkleConfigs.projectId, projectId))
        .limit(1);
    return row
        ? toConfigDto(row)
        : null;
}

export async function upsertSparkleConfig(
    userId: string,
    organizationId: string,
    projectId: string,
    input: {
        enabled: boolean;
        bundleIdentifier: string;
        feedTitle: string;
        feedDescription: string;
        defaultMinMacosVersion: string;
        notesMode: "inline_markdown" | "external_html";
        enclosureBaseUrl?: string | null;
        includeMirrorsExtension: boolean;
    },
    requestId: string | null,
): Promise<SparkleConfigDto> {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "maintainer", db);
    const normalizedEnclosure = input.enclosureBaseUrl
        ? input.enclosureBaseUrl.replace(/\/+$/, "")
        : null;
    const saved = await db.transaction(async (tx) => {
        const [row] = await tx
            .insert(projectSparkleConfigs)
            .values({
                projectId,
                organizationId,
                enabled: input.enabled,
                bundleIdentifier: input.bundleIdentifier,
                feedTitle: input.feedTitle,
                feedDescription: input.feedDescription,
                defaultMinMacosVersion: input.defaultMinMacosVersion,
                notesMode: input.notesMode,
                enclosureBaseUrl: normalizedEnclosure,
                includeMirrorsExtension: input.includeMirrorsExtension,
            })
            .onConflictDoUpdate({
                target: projectSparkleConfigs.projectId,
                set: {
                    enabled: input.enabled,
                    bundleIdentifier: input.bundleIdentifier,
                    feedTitle: input.feedTitle,
                    feedDescription: input.feedDescription,
                    defaultMinMacosVersion: input.defaultMinMacosVersion,
                    notesMode: input.notesMode,
                    enclosureBaseUrl: normalizedEnclosure,
                    includeMirrorsExtension: input.includeMirrorsExtension,
                    updatedAt: new Date(),
                },
            })
            .returning();
        if (!row) {
            throw new Error("Failed to save Sparkle config");
        }
        await recordAudit(tx, {
            organizationId,
            actorUserId: userId,
            action: "sparkle.config_updated",
            targetType: "project",
            targetId: projectId,
            metadata: {
                enabled: row.enabled,
                bundleIdentifier: row.bundleIdentifier,
                notesMode: row.notesMode,
            },
            requestId,
        });
        return row;
    });
    await invalidateSparkleCacheForProject(projectId);
    return toConfigDto(saved);
}

export async function getSparkleArtifactMetadata(
    userId: string,
    organizationId: string,
    projectId: string,
    artifactId: string,
): Promise<SparkleArtifactMetadataDto | null> {
    await requireProjectRole(userId, organizationId, projectId, "viewer");
    const db = getDb();
    const [artifact] = await db
        .select({ id: artifacts.id })
        .from(artifacts)
        .where(and(eq(artifacts.projectId, projectId), eq(artifacts.id, artifactId)))
        .limit(1);
    if (!artifact) {
        throw ApiError.notFound("ARTIFACT_NOT_FOUND", "产物不存在");
    }
    const [meta] = await db
        .select()
        .from(sparkleArtifactMetadata)
        .where(eq(sparkleArtifactMetadata.artifactId, artifactId))
        .limit(1);
    return meta
        ? toMetadataDto(meta)
        : null;
}

export async function upsertSparkleArtifactMetadata(
    userId: string,
    organizationId: string,
    projectId: string,
    artifactId: string,
    input: {
        sparkleVersion: string;
        shortVersionString: string;
        minMacosVersion?: string | null;
        maxMacosVersion?: string | null;
        installationType: "application" | "package";
        criticalUpdate: boolean;
        phasedRolloutIntervalSeconds?: number | null;
        appleTeamId?: string | null;
    },
    requestId: string | null,
): Promise<SparkleArtifactMetadataDto> {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "editor", db);
    const [row] = await db
        .select({ artifact: artifacts, target: projectTargets })
        .from(artifacts)
        .innerJoin(projectTargets, eq(artifacts.targetId, projectTargets.id))
        .where(and(eq(artifacts.projectId, projectId), eq(artifacts.id, artifactId)))
        .limit(1);
    if (!row) {
        throw ApiError.notFound("ARTIFACT_NOT_FOUND", "产物不存在");
    }
    if (row.target.platform !== "macos" || row.target.delivery !== "direct") {
        throw ApiError.badRequest(
            "SPARKLE_TARGET_INVALID",
            "仅支持为 macOS direct 目标产物配置 Sparkle 元数据",
        );
    }

    const saved = await db.transaction(async (tx) => {
        const [meta] = await tx
            .insert(sparkleArtifactMetadata)
            .values({
                artifactId,
                organizationId,
                projectId,
                sparkleVersion: input.sparkleVersion,
                shortVersionString: input.shortVersionString,
                minMacosVersion: input.minMacosVersion ?? null,
                maxMacosVersion: input.maxMacosVersion ?? null,
                installationType: input.installationType,
                criticalUpdate: input.criticalUpdate,
                phasedRolloutIntervalSeconds: input.phasedRolloutIntervalSeconds ?? null,
                appleTeamId: input.appleTeamId ?? null,
            })
            .onConflictDoUpdate({
                target: sparkleArtifactMetadata.artifactId,
                set: {
                    sparkleVersion: input.sparkleVersion,
                    shortVersionString: input.shortVersionString,
                    minMacosVersion: input.minMacosVersion ?? null,
                    maxMacosVersion: input.maxMacosVersion ?? null,
                    installationType: input.installationType,
                    criticalUpdate: input.criticalUpdate,
                    phasedRolloutIntervalSeconds: input.phasedRolloutIntervalSeconds ?? null,
                    appleTeamId: input.appleTeamId ?? null,
                    updatedAt: new Date(),
                },
            })
            .returning();
        if (!meta) {
            throw new Error("Failed to save Sparkle artifact metadata");
        }
        await recordAudit(tx, {
            organizationId,
            actorUserId: userId,
            action: "sparkle.artifact_metadata_updated",
            targetType: "artifact",
            targetId: artifactId,
            metadata: {
                projectId,
                sparkleVersion: meta.sparkleVersion,
                shortVersionString: meta.shortVersionString,
            },
            requestId,
        });
        return meta;
    });

    return toMetadataDto(saved);
}

export async function createSparklePreparation(
    userId: string,
    organizationId: string,
    projectId: string,
    input: { channelId: string; releaseId: string; targetId?: string },
    requestId: string | null,
) {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "editor", db);

    const [config] = await db
        .select()
        .from(projectSparkleConfigs)
        .where(eq(projectSparkleConfigs.projectId, projectId))
        .limit(1);
    if (!config || !config.enabled) {
        throw ApiError.conflict("SPARKLE_NOT_ENABLED", "项目尚未启用 Sparkle 分发配置");
    }
    if (!config.enclosureBaseUrl && !getPublicBaseUrl()) {
        throw ApiError.conflict(
            "DOWNLOAD_BASE_URL_MISSING",
            "请先配置 Sparkle Enclosure Base URL 或 S3_PUBLIC_BASE_URL",
        );
    }

    const keys = await requireActiveSparkleKeys(projectId);

    const [channel] = await db
        .select()
        .from(channels)
        .where(and(eq(channels.projectId, projectId), eq(channels.id, input.channelId)))
        .limit(1);
    if (!channel) {
        throw ApiError.notFound("CHANNEL_NOT_FOUND", "频道不存在");
    }

    const [release] = await db
        .select()
        .from(releases)
        .where(and(eq(releases.projectId, projectId), eq(releases.id, input.releaseId)))
        .limit(1);
    if (!release) {
        throw ApiError.notFound("RELEASE_NOT_FOUND", "版本不存在");
    }

    const macosTargets = await db
        .select()
        .from(projectTargets)
        .where(
            and(
                eq(projectTargets.projectId, projectId),
                eq(projectTargets.platform, "macos"),
                eq(projectTargets.delivery, "direct"),
                ...(
                    input.targetId
                        ? [eq(projectTargets.id, input.targetId)]
                        : []
                ),
            ),
        );
    if (macosTargets.length === 0) {
        throw ApiError.conflict("SPARKLE_TARGET_MISSING", "没有找到可用的 macOS direct 目标");
    }

    const targetIds = macosTargets.map((item) => item.id);
    const verifiedArtifacts = await db
        .select()
        .from(artifacts)
        .where(
            and(
                eq(artifacts.releaseId, release.id),
                eq(artifacts.state, "verified"),
                inArray(artifacts.targetId, targetIds),
            ),
        );
    if (verifiedArtifacts.length !== macosTargets.length) {
        throw ApiError.conflict(
            "ARTIFACT_MISSING",
            "该版本缺少部分 macOS 目标的已验证产物",
        );
    }

    const artifactIds = verifiedArtifacts.map((item) => item.id);
    const metaRows = await db
        .select()
        .from(sparkleArtifactMetadata)
        .where(inArray(sparkleArtifactMetadata.artifactId, artifactIds));
    const metaByArtifactId = new Set(metaRows.map((item) => item.artifactId));
    for (const artifact of verifiedArtifacts) {
        if (!metaByArtifactId.has(artifact.id)) {
            throw ApiError.conflict(
                "SPARKLE_METADATA_MISSING",
                `产物 ${artifact.fileName} 尚未配置 Sparkle 版本元数据`,
            );
        }
    }

    const createdJobs = await db.transaction(async (tx) => {
        const [lockedChannel] = await tx
            .select()
            .from(channels)
            .where(eq(channels.id, channel.id))
            .for("update");
        if (!lockedChannel) {
            throw ApiError.notFound("CHANNEL_NOT_FOUND", "频道不存在");
        }
        const [maxDepSeq] = await tx
            .select({
                value: sql<number>`cast(coalesce(max(
                ${sparklePublications.deploymentSequence}
                ),
                0
                )
                as
                int
                )`,
            })
            .from(sparklePublications)
            .where(eq(sparklePublications.channelId, channel.id));
        const deploymentSequence = (
                                       maxDepSeq?.value ?? 0
                                   ) + 1;
        const deploymentId = randomUUID();
        const jobsOut = [];

        for (const artifact of verifiedArtifacts) {
            const [maxPubSeq] = await tx
                .select({
                    value: sql<number>`cast(coalesce(max(
                    ${sparklePublications.publicationSequence}
                    ),
                    0
                    )
                    as
                    int
                    )`,
                })
                .from(sparklePublications)
                .where(
                    and(
                        eq(sparklePublications.channelId, channel.id),
                        eq(sparklePublications.targetId, artifact.targetId),
                    ),
                );
            const publicationSequence = (
                                            maxPubSeq?.value ?? 0
                                        ) + 1;
            const job = await createJob(tx, {
                organizationId,
                projectId,
                kind: "prepare_sparkle",
                createdBy: userId,
                payload: {
                    kind: "release",
                    channelId: channel.id,
                    releaseId: release.id,
                    targetId: artifact.targetId,
                    artifactId: artifact.id,
                    deploymentId,
                    deploymentSequence,
                    publicationSequence,
                    keys,
                },
            });
            jobsOut.push(job);
        }

        await recordAudit(tx, {
            organizationId,
            actorUserId: userId,
            action: "sparkle.preparation_created",
            targetType: "release",
            targetId: release.id,
            metadata: {
                projectId,
                channelId: channel.id,
                targetCount: verifiedArtifacts.length,
            },
            requestId,
        });

        return jobsOut;
    });

    return { items: createdJobs.map(toJobDto) };
}

export async function createSparklePausePreparation(
    userId: string,
    organizationId: string,
    projectId: string,
    channelId: string,
    input: { targetId?: string },
    requestId: string | null,
) {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "maintainer", db);
    const [config] = await db
        .select()
        .from(projectSparkleConfigs)
        .where(eq(projectSparkleConfigs.projectId, projectId))
        .limit(1);
    if (!config || !config.enabled) {
        throw ApiError.conflict("SPARKLE_NOT_ENABLED", "项目尚未启用 Sparkle 分发配置");
    }
    const keys = await requireActiveSparkleKeys(projectId);

    const createdJobs = await db.transaction(async (tx) => {
        const [lockedChannel] = await tx
            .select()
            .from(channels)
            .where(and(eq(channels.projectId, projectId), eq(channels.id, channelId)))
            .for("update");
        if (!lockedChannel) {
            throw ApiError.notFound("CHANNEL_NOT_FOUND", "频道不存在");
        }
        const pointers = await tx
            .select()
            .from(channelSparklePointers)
            .where(
                and(
                    eq(channelSparklePointers.channelId, channelId),
                    ...(
                        input.targetId
                            ? [eq(channelSparklePointers.targetId, input.targetId)]
                            : []
                    ),
                ),
            );
        if (pointers.length === 0) {
            throw ApiError.conflict("NO_DEPLOYMENT", "频道当前没有激活的 Sparkle Appcast");
        }
        const [maxDepSeq] = await tx
            .select({
                value: sql<number>`cast(coalesce(max(
                ${sparklePublications.deploymentSequence}
                ),
                0
                )
                as
                int
                )`,
            })
            .from(sparklePublications)
            .where(eq(sparklePublications.channelId, channelId));
        const deploymentSequence = (
                                       maxDepSeq?.value ?? 0
                                   ) + 1;
        const deploymentId = randomUUID();
        const jobsOut = [];

        for (const pointer of pointers) {
            const [maxPubSeq] = await tx
                .select({
                    value: sql<number>`cast(coalesce(max(
                    ${sparklePublications.publicationSequence}
                    ),
                    0
                    )
                    as
                    int
                    )`,
                })
                .from(sparklePublications)
                .where(
                    and(
                        eq(sparklePublications.channelId, channelId),
                        eq(sparklePublications.targetId, pointer.targetId),
                    ),
                );
            const publicationSequence = (
                                            maxPubSeq?.value ?? 0
                                        ) + 1;
            const job = await createJob(tx, {
                organizationId,
                projectId,
                kind: "prepare_sparkle",
                createdBy: userId,
                payload: {
                    kind: "pause",
                    channelId,
                    targetId: pointer.targetId,
                    deploymentId,
                    deploymentSequence,
                    publicationSequence,
                    keys,
                },
            });
            jobsOut.push(job);
        }

        await recordAudit(tx, {
            organizationId,
            actorUserId: userId,
            action: "sparkle.pause_preparation_created",
            targetType: "channel",
            targetId: channelId,
            metadata: { projectId, targetCount: pointers.length },
            requestId,
        });

        return jobsOut;
    });

    return { items: createdJobs.map(toJobDto) };
}

export async function buildSparkleXmlArtifacts(input: {
    projectId: string;
    channelId: string;
    targetId: string;
    kind: "release" | "pause";
    releaseId?: string | null;
    deploymentId: string;
    deploymentSequence: number;
    publicationSequence: number;
    keys: Array<{ scheme: "ml-dsa-87" | "rsa-4096"; keyId: string }>;
    publishedAt: Date;
    expiresAt: Date;
}) {
    const db = getDb();
    const [config] = await db
        .select()
        .from(projectSparkleConfigs)
        .where(eq(projectSparkleConfigs.projectId, input.projectId))
        .limit(1);
    if (!config || !config.enabled) {
        throw ApiError.conflict("SPARKLE_NOT_ENABLED", "项目尚未启用 Sparkle 分发配置");
    }
    const [projectRow] = await db
        .select({ project: projects, org: organizations })
        .from(projects)
        .innerJoin(organizations, eq(projects.organizationId, organizations.id))
        .where(eq(projects.id, input.projectId))
        .limit(1);
    if (!projectRow) {
        throw ApiError.notFound("PROJECT_NOT_FOUND", "项目不存在");
    }
    const [channel] = await db
        .select()
        .from(channels)
        .where(and(eq(channels.projectId, input.projectId), eq(channels.id, input.channelId)))
        .limit(1);
    if (!channel) {
        throw ApiError.notFound("CHANNEL_NOT_FOUND", "频道不存在");
    }

    const appOrigin = getEnv().APP_ORIGIN.replace(/\/+$/, "");
    const feedLink = `${appOrigin}/v3/${projectRow.org.slug}/${projectRow.project.slug}/sparkle/${channel.slug}/appcast.xml`;

    if (input.kind === "pause") {
        return buildSparklePauseAppcastXml({
            feedTitle: config.feedTitle,
            feedDescription: config.feedDescription,
            feedLanguage: projectRow.project.defaultLocale,
            feedLink,
            bundleIdentifier: config.bundleIdentifier,
            deploymentId: input.deploymentId,
            deploymentSequence: input.deploymentSequence,
            publicationSequence: input.publicationSequence,
            requiredKeys: input.keys,
            publishedAt: input.publishedAt,
            expiresAt: input.expiresAt,
        });
    }

    if (!input.releaseId) {
        throw ApiError.conflict("RELEASE_NOT_FOUND", "发布记录缺少 releaseId");
    }
    const [release] = await db
        .select()
        .from(releases)
        .where(and(eq(releases.projectId, input.projectId), eq(releases.id, input.releaseId)))
        .limit(1);
    if (!release) {
        throw ApiError.notFound("RELEASE_NOT_FOUND", "版本不存在");
    }
    const [target] = await db
        .select()
        .from(projectTargets)
        .where(and(
            eq(projectTargets.projectId, input.projectId),
            eq(projectTargets.id, input.targetId),
        ))
        .limit(1);
    if (!target || target.platform !== "macos" || target.delivery !== "direct") {
        throw ApiError.conflict("SPARKLE_TARGET_INVALID", "目标不是 macOS direct");
    }
    const [artifact] = await db
        .select()
        .from(artifacts)
        .where(
            and(
                eq(artifacts.releaseId, release.id),
                eq(artifacts.targetId, target.id),
                eq(artifacts.state, "verified"),
            ),
        )
        .limit(1);
    if (!artifact || !artifact.objectKey || !artifact.verifiedSha256 || !artifact.verifiedSize) {
        throw ApiError.conflict("ARTIFACT_MISSING", "缺少已验证的 macOS 产物");
    }
    const [meta] = await db
        .select()
        .from(sparkleArtifactMetadata)
        .where(eq(sparkleArtifactMetadata.artifactId, artifact.id))
        .limit(1);
    if (!meta) {
        throw ApiError.conflict("SPARKLE_METADATA_MISSING", "产物缺少 Sparkle 版本元数据");
    }

    const enclosureUrl = config.enclosureBaseUrl
        ? `${config.enclosureBaseUrl.replace(/\/+$/, "")}/${artifact.objectKey}`
        : publicObjectUrl(artifact.objectKey);
    if (!enclosureUrl) {
        throw ApiError.conflict("DOWNLOAD_BASE_URL_MISSING", "S3_PUBLIC_BASE_URL 未配置");
    }

    const noteRows = await db
        .select()
        .from(releaseNotes)
        .where(eq(releaseNotes.releaseId, release.id));
    const notesMap = new Map(noteRows.map((row) => [row.locale, row.notesMarkdown]));
    if (!notesMap.has(projectRow.project.defaultLocale) && release.notes) {
        notesMap.set(projectRow.project.defaultLocale, release.notes);
    }
    const inlineNotesMarkdown =
        notesMap.get(projectRow.project.defaultLocale) ?? release.notes ?? "";
    const externalNotesLinks =
        config.notesMode === "external_html"
            ? Array.from(notesMap.keys())
                .sort()
                .map((locale) => (
                    {
                        locale,
                        url: `${appOrigin}/v3/${projectRow.org.slug}/${projectRow.project.slug}/sparkle/notes/${release.id}/${locale}.html`,
                    }
                ))
            : [];

    const mirrors: Array<{ url: string; sha256: string }> = [];
    if (config.includeMirrorsExtension) {
        const readyMirrors = await db
            .select({ mirror: storageMirrors, state: objectMirrorStates })
            .from(objectMirrorStates)
            .innerJoin(storageMirrors, eq(objectMirrorStates.mirrorId, storageMirrors.id))
            .where(
                and(
                    eq(objectMirrorStates.projectId, input.projectId),
                    eq(objectMirrorStates.objectKey, artifact.objectKey),
                    eq(objectMirrorStates.state, "ready"),
                    eq(storageMirrors.enabled, true),
                ),
            );
        for (const item of readyMirrors) {
            if (!item.mirror.publicBaseUrl) {
                continue;
            }
            const base = item.mirror.publicBaseUrl.replace(/\/+$/, "");
            mirrors.push({
                url: `${base}/${artifact.objectKey}`,
                sha256: artifact.verifiedSha256,
            });
        }
    }

    return buildSparkleReleaseAppcastXml({
        feedTitle: config.feedTitle,
        feedDescription: config.feedDescription,
        feedLanguage: projectRow.project.defaultLocale,
        feedLink,
        bundleIdentifier: config.bundleIdentifier,
        deploymentId: input.deploymentId,
        deploymentSequence: input.deploymentSequence,
        publicationSequence: input.publicationSequence,
        releaseId: release.id,
        releaseVersion: release.version,
        sparkleVersion: meta.sparkleVersion,
        shortVersionString: meta.shortVersionString,
        minMacosVersion: meta.minMacosVersion ?? config.defaultMinMacosVersion,
        maxMacosVersion: meta.maxMacosVersion ?? null,
        arch: target.arch,
        installationType: meta.installationType as "application" | "package",
        criticalUpdate: meta.criticalUpdate,
        phasedRolloutIntervalSeconds: meta.phasedRolloutIntervalSeconds ?? null,
        appleTeamId: meta.appleTeamId ?? null,
        notesMode: config.notesMode as "inline_markdown" | "external_html",
        inlineNotesMarkdown,
        externalNotesLinks,
        enclosureUrl,
        enclosureSize: artifact.verifiedSize,
        enclosureSha256: artifact.verifiedSha256,
        includeMirrorsExtension: config.includeMirrorsExtension,
        mirrors,
        requiredKeys: input.keys,
        publishedAt: input.publishedAt,
        expiresAt: input.expiresAt,
    });
}

export async function listSparklePublications(
    userId: string,
    organizationId: string,
    projectId: string,
    channelId?: string,
): Promise<SparklePublicationDto[]> {
    await requireProjectRole(userId, organizationId, projectId, "viewer");
    const rows = await getDb()
        .select()
        .from(sparklePublications)
        .where(
            and(
                eq(sparklePublications.projectId, projectId),
                ...(
                    channelId
                        ? [eq(sparklePublications.channelId, channelId)]
                        : []
                ),
            ),
        )
        .orderBy(
            desc(sparklePublications.createdAt),
            desc(sparklePublications.publicationSequence),
        );
    return rows.map(toPublicationDto);
}

export async function getSparklePublication(
    userId: string,
    organizationId: string,
    projectId: string,
    publicationId: string,
): Promise<SparklePublicationDto> {
    await requireProjectRole(userId, organizationId, projectId, "viewer");
    const [row] = await getDb()
        .select()
        .from(sparklePublications)
        .where(
            and(
                eq(sparklePublications.projectId, projectId),
                eq(sparklePublications.id, publicationId),
            ),
        )
        .limit(1);
    if (!row) {
        throw ApiError.notFound("PUBLICATION_NOT_FOUND", "Sparkle 发布记录不存在");
    }
    return toPublicationDto(row);
}

export async function getSparklePublicationContent(
    userId: string,
    organizationId: string,
    projectId: string,
    publicationId: string,
): Promise<{ bytes: Uint8Array; contentType: string; sha256: string }> {
    await requireProjectRole(userId, organizationId, projectId, "viewer");
    const [publication] = await getDb()
        .select()
        .from(sparklePublications)
        .where(
            and(
                eq(sparklePublications.projectId, projectId),
                eq(sparklePublications.id, publicationId),
            ),
        )
        .limit(1);
    if (!publication) {
        throw ApiError.notFound("PUBLICATION_NOT_FOUND", "Sparkle 发布记录不存在");
    }
    return {
        bytes: await readObjectBytes({
            bucket: getStorageBucket(),
            key: publication.objectKey,
        }),
        contentType: "application/xml; charset=utf-8",
        sha256: publication.sha256,
    };
}

export async function listSparkleChannelPointers(
    userId: string,
    organizationId: string,
    projectId: string,
    channelId: string,
): Promise<SparklePointerDto[]> {
    await requireProjectRole(userId, organizationId, projectId, "viewer");
    const db = getDb();
    const [channel] = await db
        .select({ id: channels.id })
        .from(channels)
        .where(and(eq(channels.projectId, projectId), eq(channels.id, channelId)))
        .limit(1);
    if (!channel) {
        throw ApiError.notFound("CHANNEL_NOT_FOUND", "频道不存在");
    }
    const rows = await db
        .select({ pointer: channelSparklePointers, publication: sparklePublications })
        .from(channelSparklePointers)
        .innerJoin(
            sparklePublications,
            eq(channelSparklePointers.publicationId, sparklePublications.id),
        )
        .where(eq(channelSparklePointers.channelId, channelId));
    return rows.map((row) => (
        {
            channelId: row.pointer.channelId,
            targetId: row.pointer.targetId,
            publicationId: row.pointer.publicationId,
            updatedAt: row.pointer.updatedAt.toISOString(),
            publication: toPublicationDto(row.publication),
        }
    ));
}

export async function submitSparkleSignatures(
    userId: string,
    organizationId: string,
    projectId: string,
    publicationId: string,
    signatures: Array<{ scheme: ManifestScheme; keyId: string; signature: string }>,
    requestId: string | null,
): Promise<SparklePublicationDto> {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "maintainer", db);

    const [publication] = await db
        .select()
        .from(sparklePublications)
        .where(
            and(
                eq(sparklePublications.projectId, projectId),
                eq(sparklePublications.id, publicationId),
            ),
        )
        .limit(1);
    if (!publication) {
        throw ApiError.notFound("PUBLICATION_NOT_FOUND", "Sparkle 发布记录不存在");
    }
    if (publication.state === "verified") {
        return toPublicationDto(publication);
    }
    if (publication.state !== "awaiting_signature") {
        throw ApiError.conflict("PUBLICATION_NOT_SIGNABLE", "当前 Sparkle 发布记录不能提交签名");
    }
    if (publication.expiresAt <= new Date()) {
        throw ApiError.conflict(
            "SPARKLE_PUBLICATION_EXPIRED",
            "Sparkle Appcast 已过期，无法提交签名",
        );
    }

    const bytes = await readObjectBytes({
        bucket: getStorageBucket(),
        key: publication.objectKey,
    });
    const actualSha256 = createHash("sha256").update(bytes).digest("hex");
    if (actualSha256 !== publication.sha256) {
        throw ApiError.conflict("MANIFEST_INTEGRITY_MISMATCH", "Sparkle XML 哈希与记录不一致");
    }

    const policy = publication.signaturePolicySnapshot as {
        required?: Array<{ scheme: ManifestScheme; keyId: string }>;
    };
    const required = policy.required ?? [];
    if (required.length === 0) {
        throw ApiError.conflict("SIGNATURE_POLICY_INVALID", "Sparkle 发布记录缺少签名策略");
    }

    const provided = new Map(
        signatures.map((sig) => [`${sig.scheme}:${sig.keyId}`, sig]),
    );
    const metrics = getMetrics();

    for (const requirement of required) {
        const providedSignature = provided.get(`${requirement.scheme}:${requirement.keyId}`);
        if (!providedSignature) {
            metrics.signatureVerificationsTotal.inc({
                scheme: requirement.scheme,
                outcome: "missing",
            });
            await recordAuditSafe(db, {
                organizationId,
                actorUserId: userId,
                action: "sparkle.signature_verification_failed",
                targetType: "sparkle_publication",
                targetId: publicationId,
                metadata: {
                    projectId,
                    scheme: requirement.scheme,
                    keyId: requirement.keyId,
                    reason: "SIGNATURE_REQUIRED",
                },
                requestId,
            });
            throw ApiError.conflict("SIGNATURE_REQUIRED", `缺少 ${requirement.scheme} 签名`);
        }

        const [key] = await db
            .select()
            .from(signingKeys)
            .where(
                and(
                    eq(signingKeys.projectId, projectId),
                    eq(signingKeys.usage, "sparkle_feed"),
                    eq(signingKeys.scheme, requirement.scheme),
                    eq(signingKeys.keyId, requirement.keyId),
                ),
            )
            .limit(1);
        if (!key || key.state !== "active") {
            metrics.signatureVerificationsTotal.inc({
                scheme: requirement.scheme,
                outcome: "key_invalid",
            });
            await recordAuditSafe(db, {
                organizationId,
                actorUserId: userId,
                action: "sparkle.signature_verification_failed",
                targetType: "sparkle_publication",
                targetId: publicationId,
                metadata: {
                    projectId,
                    scheme: requirement.scheme,
                    keyId: requirement.keyId,
                    reason: "SIGNING_KEY_REVOKED",
                },
                requestId,
            });
            throw ApiError.conflict("SIGNING_KEY_REVOKED", "Sparkle 签名公钥不存在或不是 active");
        }

        const valid = verifyManifestSignature({
            bytes,
            scheme: requirement.scheme,
            publicKeyDer: key.publicKeyDer,
            signatureBase64: providedSignature.signature,
            domain: "sparkle",
        });
        if (!valid) {
            metrics.signatureVerificationsTotal.inc({
                scheme: requirement.scheme,
                outcome: "invalid",
            });
            await recordAuditSafe(db, {
                organizationId,
                actorUserId: userId,
                action: "sparkle.signature_verification_failed",
                targetType: "sparkle_publication",
                targetId: publicationId,
                metadata: {
                    projectId,
                    scheme: requirement.scheme,
                    keyId: requirement.keyId,
                    reason: "SIGNATURE_INVALID",
                },
                requestId,
            });
            throw ApiError.badRequest("SIGNATURE_INVALID", `${requirement.scheme} 签名无效`);
        }
    }

    for (const requirement of required) {
        const providedSignature = provided.get(`${requirement.scheme}:${requirement.keyId}`)!;
        const suffix = requirement.scheme === "ml-dsa-87"
            ? "mldsa"
            : "rsa";
        await putObject({
            bucket: getStorageBucket(),
            key: sparkleSignatureKey({ projectId, sha256: publication.sha256, suffix }),
            body: Buffer.from(providedSignature.signature, "base64"),
            contentType: "application/octet-stream",
            cacheControl: "public, max-age=31536000, immutable",
            ifNoneMatch: true,
        });
    }

    const verified = await db.transaction(async (tx) => {
        const now = new Date();
        await tx
            .delete(sparkleSignatures)
            .where(eq(sparkleSignatures.publicationId, publicationId));
        for (const requirement of required) {
            const providedSignature = provided.get(`${requirement.scheme}:${requirement.keyId}`)!;
            await tx.insert(sparkleSignatures).values({
                organizationId,
                projectId,
                publicationId,
                scheme: requirement.scheme,
                keyId: requirement.keyId,
                signatureBase64: providedSignature.signature,
            });
            metrics.signatureVerificationsTotal.inc({
                scheme: requirement.scheme,
                outcome: "verified",
            });
        }
        const [updated] = await tx
            .update(sparklePublications)
            .set({
                state: "verified",
                verifiedAt: now,
            })
            .where(eq(sparklePublications.id, publicationId))
            .returning();
        if (!updated) {
            throw new Error("Failed to update Sparkle publication");
        }
        let finalPublication = updated;

        if (publication.kind === "renewal" && publication.renewedFromId) {
            const swapped = await tx
                .update(channelSparklePointers)
                .set({ publicationId, updatedAt: now })
                .where(
                    and(
                        eq(channelSparklePointers.channelId, publication.channelId),
                        eq(channelSparklePointers.targetId, publication.targetId),
                        eq(channelSparklePointers.publicationId, publication.renewedFromId),
                    ),
                )
                .returning({ channelId: channelSparklePointers.channelId });
            if (swapped.length > 0) {
                const [live] = await tx
                    .update(sparklePublications)
                    .set({ publishedAt: now })
                    .where(eq(sparklePublications.id, publicationId))
                    .returning();
                if (live) {
                    finalPublication = live;
                }
            }
        }

        await recordAudit(tx, {
            organizationId,
            actorUserId: userId,
            action: "sparkle.signatures_verified",
            targetType: "sparkle_publication",
            targetId: publicationId,
            metadata: { projectId, schemes: required.map((item) => item.scheme) },
            requestId,
        });
        return finalPublication;
    });

    if (publication.kind === "renewal") {
        await invalidateSparkleCacheForProject(projectId, publication.channelId);
    }
    return toPublicationDto(verified);
}

export async function activateSparklePublication(
    userId: string,
    organizationId: string,
    projectId: string,
    publicationId: string,
    requestId: string | null,
): Promise<SparklePublicationDto> {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "maintainer", db);

    const activated = await db.transaction(async (tx) => {
        const [publication] = await tx
            .select()
            .from(sparklePublications)
            .where(
                and(
                    eq(sparklePublications.projectId, projectId),
                    eq(sparklePublications.id, publicationId),
                ),
            )
            .for("update");
        if (!publication) {
            throw ApiError.notFound("PUBLICATION_NOT_FOUND", "Sparkle 发布记录不存在");
        }
        if (publication.state !== "verified") {
            throw ApiError.conflict("PUBLICATION_NOT_READY", "Sparkle 发布记录尚未完成签名验证");
        }
        const now = new Date();
        if (publication.expiresAt <= now) {
            throw ApiError.conflict(
                "SPARKLE_PUBLICATION_EXPIRED",
                "Sparkle Appcast 已过期，请重新准备",
            );
        }

        const sigRows = await tx
            .select({ scheme: sparkleSignatures.scheme, keyId: sparkleSignatures.keyId })
            .from(sparkleSignatures)
            .where(eq(sparkleSignatures.publicationId, publication.id));
        if (sigRows.length < 2) {
            throw ApiError.conflict("SIGNATURE_REQUIRED", "Sparkle 发布记录缺少双签名");
        }
        const keyRows = await tx
            .select({
                scheme: signingKeys.scheme,
                keyId: signingKeys.keyId,
                state: signingKeys.state,
            })
            .from(signingKeys)
            .where(
                and(
                    eq(signingKeys.projectId, projectId),
                    eq(signingKeys.usage, "sparkle_feed"),
                    inArray(
                        signingKeys.keyId,
                        sigRows.map((item) => item.keyId),
                    ),
                ),
            );
        const keyStateMap = new Map(
            keyRows.map((row) => [`${row.scheme}:${row.keyId}`, row.state]),
        );
        for (const sig of sigRows) {
            const keyState = keyStateMap.get(`${sig.scheme}:${sig.keyId}`);
            if (!keyState || keyState === "revoked") {
                throw ApiError.conflict(
                    "SIGNING_KEY_REVOKED",
                    "Sparkle 签名使用的公钥已被吊销，请重新签名",
                );
            }
        }

        if (publication.kind === "release" && publication.releaseId) {
            const [artifact] = await tx
                .select()
                .from(artifacts)
                .where(
                    and(
                        eq(artifacts.releaseId, publication.releaseId),
                        eq(artifacts.targetId, publication.targetId),
                    ),
                )
                .limit(1);
            if (!artifact?.objectKey || artifact.state !== "verified") {
                throw ApiError.conflict("ARTIFACT_MISSING", "Sparkle 发布缺少对应 macOS 产物");
            }
            const requiredStates = await tx
                .select({
                    state: objectMirrorStates.state,
                    mirrorName: storageMirrors.name,
                })
                .from(storageMirrors)
                .leftJoin(
                    objectMirrorStates,
                    and(
                        eq(objectMirrorStates.mirrorId, storageMirrors.id),
                        eq(objectMirrorStates.objectKey, artifact.objectKey),
                    ),
                )
                .where(
                    and(
                        eq(storageMirrors.projectId, projectId),
                        eq(storageMirrors.required, true),
                        eq(storageMirrors.enabled, true),
                    ),
                );
            const missingMirror = requiredStates.find((item) => item.state !== "ready");
            if (missingMirror) {
                throw ApiError.conflict(
                    "MIRROR_NOT_READY",
                    `必需镜像 ${missingMirror.mirrorName} 还没有同步完成`,
                );
            }
        }

        await tx
            .insert(channelSparklePointers)
            .values({
                channelId: publication.channelId,
                targetId: publication.targetId,
                publicationId: publication.id,
                updatedAt: now,
            })
            .onConflictDoUpdate({
                target: [channelSparklePointers.channelId, channelSparklePointers.targetId],
                set: { publicationId: publication.id, updatedAt: now },
            });

        const [updated] = await tx
            .update(sparklePublications)
            .set({ publishedAt: now })
            .where(eq(sparklePublications.id, publication.id))
            .returning();
        if (!updated) {
            throw new Error("Failed to activate Sparkle publication");
        }

        await recordAudit(tx, {
            organizationId,
            actorUserId: userId,
            action: "sparkle.publication_activated",
            targetType: "sparkle_publication",
            targetId: publication.id,
            metadata: {
                projectId,
                channelId: publication.channelId,
                targetId: publication.targetId,
                kind: publication.kind,
            },
            requestId,
        });

        return updated;
    });

    await invalidateSparkleCacheForProject(projectId, activated.channelId);
    return toPublicationDto(activated);
}

export async function renewSparklePublication(
    userId: string,
    organizationId: string,
    projectId: string,
    publicationId: string,
    requestId: string | null,
): Promise<SparklePublicationDto> {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "maintainer", db);

    const [publication] = await db
        .select()
        .from(sparklePublications)
        .where(
            and(
                eq(sparklePublications.projectId, projectId),
                eq(sparklePublications.id, publicationId),
            ),
        )
        .limit(1);
    if (!publication) {
        throw ApiError.notFound("PUBLICATION_NOT_FOUND", "Sparkle 发布记录不存在");
    }
    if (publication.state !== "verified" || publication.publishedAt === null) {
        throw ApiError.conflict(
            "PUBLICATION_NOT_RENEWABLE",
            "只有已激活且已验证的 Sparkle 记录可以续签",
        );
    }
    if (publication.kind !== "release" && publication.kind !== "pause") {
        throw ApiError.conflict("PUBLICATION_NOT_RENEWABLE", "当前 Sparkle 记录不支持续签");
    }

    const keys = await requireActiveSparkleKeys(projectId);
    const now = new Date();
    const expiresAt = new Date(
        now.getTime() + getEnv().MANIFEST_EXPIRY_DAYS * 24 * 60 * 60 * 1000,
    );

    const [maxPub] = await db
        .select({
            value: sql<number>`cast(coalesce(max(
            ${sparklePublications.publicationSequence}
            ),
            0
            )
            as
            int
            )`,
        })
        .from(sparklePublications)
        .where(
            and(
                eq(sparklePublications.channelId, publication.channelId),
                eq(sparklePublications.targetId, publication.targetId),
            ),
        );
    const nextSequence = (
                             maxPub?.value ?? 0
                         ) + 1;
    const deploymentId = publication.deploymentId ?? randomUUID();

    const built = await buildSparkleXmlArtifacts({
        projectId,
        channelId: publication.channelId,
        targetId: publication.targetId,
        kind: publication.kind,
        releaseId: publication.releaseId,
        deploymentId,
        deploymentSequence: publication.deploymentSequence,
        publicationSequence: nextSequence,
        keys,
        publishedAt: now,
        expiresAt,
    });

    const objectKey = sparklePublicationKey({ projectId, sha256: built.sha256 });
    await putObject({
        bucket: getStorageBucket(),
        key: objectKey,
        body: built.bytes,
        contentType: "application/xml; charset=utf-8",
        cacheControl: "public, max-age=31536000, immutable",
        ifNoneMatch: true,
    });

    const created = await db.transaction(async (tx) => {
        const [inserted] = await tx
            .insert(sparklePublications)
            .values({
                organizationId,
                projectId,
                channelId: publication.channelId,
                targetId: publication.targetId,
                releaseId: publication.releaseId,
                deploymentId: publication.deploymentId,
                kind: "renewal",
                deploymentSequence: publication.deploymentSequence,
                publicationSequence: nextSequence,
                objectKey,
                sha256: built.sha256,
                signaturePolicySnapshot: built.signaturePolicy,
                expiresAt,
                state: "awaiting_signature",
                renewedFromId: publication.id,
                createdBy: userId,
            })
            .returning();
        if (!inserted) {
            throw new Error("Failed to create Sparkle renewal");
        }
        await recordAudit(tx, {
            organizationId,
            actorUserId: userId,
            action: "sparkle.renewal_created",
            targetType: "sparkle_publication",
            targetId: inserted.id,
            metadata: { projectId, renewedFromId: publication.id },
            requestId,
        });
        return inserted;
    });

    return toPublicationDto(created);
}

export async function getActiveMacosSparkleLinkage(projectId: string, channelId: string) {
    const db = getDb();
    const [config] = await db
        .select()
        .from(projectSparkleConfigs)
        .where(eq(projectSparkleConfigs.projectId, projectId))
        .limit(1);
    if (!config || !config.enabled) {
        return { enabled: false, activePointerCount: 0 };
    }
    const pointers = await db
        .select({ targetId: channelSparklePointers.targetId })
        .from(channelSparklePointers)
        .where(eq(channelSparklePointers.channelId, channelId));
    return { enabled: true, activePointerCount: pointers.length };
}

export { deployments };
