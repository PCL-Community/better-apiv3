import { requireLockedOrganizationRole } from "@/modules/access/service";
import { invalidateChannelSparkleCache } from "@/infrastructure/cache/public-cache";
import { type Database, getDb } from "@/infrastructure/db";
import {
    artifacts,
    automationPlans,
    channels,
    channelSparklePointers,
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
import { getEnv } from "@/infrastructure/config";
import { ApiError } from "@/infrastructure/http/errors";
import { getMetrics } from "@/infrastructure/metrics";
import { type ManifestScheme, verifyManifestSignature } from "@/infrastructure/signing/manifest";
import { publicObjectUrl, sparkleSignatureKey } from "@/infrastructure/storage/keys";
import { getStorageBucket, putObject, readObjectBytes } from "@/infrastructure/storage/s3";
import { recordAudit, recordAuditSafe } from "@/modules/audit/service";
import { requireProjectRole } from "@/modules/projects/service";
import { publicReleaseNotes } from "@/modules/publishing/public-notes";
import { and, desc, eq, inArray } from "drizzle-orm";
import { createHash } from "node:crypto";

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

export async function invalidateSparkleCacheForProject(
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

export async function requireActiveSparkleKeys(
    projectId: string,
    allowed?: { scheme: string; keyId: string }[] | null,
    db: Pick<Database, "selectDistinctOn"> = getDb(),
) {
    const keys = await db
        .selectDistinctOn([signingKeys.scheme], {
            scheme: signingKeys.scheme,
            keyId: signingKeys.keyId,
        })
        .from(signingKeys)
        .where(
            and(
                eq(signingKeys.projectId, projectId),
                eq(signingKeys.usage, "sparkle_feed"),
                eq(signingKeys.state, "active"),
                allowed
                    ? inArray(
                          signingKeys.keyId,
                          allowed.map((key) => key.keyId),
                      )
                    : undefined,
            ),
        )
        .orderBy(signingKeys.scheme, desc(signingKeys.createdAt), desc(signingKeys.id));
    const mldsa = keys.find((key) => key.scheme === "ml-dsa-87");
    const rsa = keys.find((key) => key.scheme === "rsa-4096");
    if (
        !mldsa
        || !rsa
        || (allowed
            && !keys.every((key) =>
                allowed.some((pin) => key.keyId === pin.keyId && key.scheme === pin.scheme),
            ))
    ) {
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
    return row ? toConfigDto(row) : null;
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
        await requireLockedOrganizationRole(tx, userId, organizationId, "maintainer");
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
    return meta ? toMetadataDto(meta) : null;
}

export async function buildSparkleXmlArtifacts(input: {
    edSignature?: string;
    projectId: string;
    channelId: string;
    targetId: string;
    kind: "release" | "pause";
    releaseId: string;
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
    const [source] = await db
        .select({ release: releases, channelSlug: channels.slug })
        .from(automationPlans)
        .innerJoin(releases, eq(releases.id, automationPlans.id))
        .innerJoin(channels, eq(channels.id, automationPlans.channelId))
        .where(
            and(
                eq(automationPlans.id, input.releaseId),
                eq(automationPlans.channelId, input.channelId),
                eq(releases.projectId, input.projectId),
                eq(channels.projectId, input.projectId),
            ),
        )
        .limit(1);
    if (!source) {
        throw ApiError.notFound("RELEASE_NOT_FOUND", "频道中没有该版本");
    }

    const { release, channelSlug } = source;
    const appOrigin = getEnv().APP_ORIGIN.replace(/\/+$/, "");
    const feedLink = `${appOrigin}/v3/${projectRow.org.slug}/${projectRow.project.slug}/sparkle/${channelSlug}/appcast.xml`;

    if (input.kind === "pause") {
        return buildSparklePauseAppcastXml({
            feedTitle: config.feedTitle,
            feedDescription: config.feedDescription,
            feedLanguage: projectRow.project.defaultLocale,
            feedLink,
            bundleIdentifier: config.bundleIdentifier,
            deploymentId: release.id,
            deploymentSequence: input.deploymentSequence,
            publicationSequence: input.publicationSequence,
            requiredKeys: input.keys,
            publishedAt: input.publishedAt,
            expiresAt: input.expiresAt,
        });
    }

    const [target] = await db
        .select()
        .from(projectTargets)
        .where(
            and(
                eq(projectTargets.projectId, input.projectId),
                eq(projectTargets.id, input.targetId),
            ),
        )
        .limit(1);
    if (!target || target.platform !== "macos" || target.delivery !== "direct") {
        throw ApiError.conflict("SPARKLE_TARGET_INVALID", "目标不是 macOS direct");
    }
    const [artifact] = await db
        .select()
        .from(artifacts)
        .where(
            and(
                eq(artifacts.projectId, input.projectId),
                eq(artifacts.releaseId, release.id),
                eq(artifacts.targetId, target.id),
            ),
        )
        .limit(1);
    if (!artifact) {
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
    const notesMap = publicReleaseNotes(projectRow.project, release.notes, noteRows);
    const inlineNotesMarkdown =
        notesMap.get(projectRow.project.defaultLocale) ?? notesMap.values().next().value ?? "";
    const externalNotesLinks =
        config.notesMode === "external_html"
            ? Array.from(notesMap.keys())
                  .sort()
                  .map((locale) => ({
                      locale,
                      url: `${appOrigin}/v3/${projectRow.org.slug}/${projectRow.project.slug}/sparkle/notes/${release.id}/${locale}.html`,
                  }))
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
                sha256: artifact.sha256,
            });
        }
    }

    return buildSparkleReleaseAppcastXml({
        feedTitle: config.feedTitle,
        feedDescription: config.feedDescription,
        feedLanguage: projectRow.project.defaultLocale,
        feedLink: `${feedLink}?arch=${target.arch}&package_format=${target.packageFormat}`,
        bundleIdentifier: config.bundleIdentifier,
        deploymentId: release.id,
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
        enclosureSize: artifact.size,
        edSignature: input.edSignature,
        enclosureSha256: artifact.sha256,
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
                ...(channelId ? [eq(sparklePublications.channelId, channelId)] : []),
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
    return rows.map((row) => ({
        channelId: row.pointer.channelId,
        targetId: row.pointer.targetId,
        publicationId: row.pointer.publicationId,
        updatedAt: row.pointer.updatedAt.toISOString(),
        publication: toPublicationDto(row.publication),
    }));
}

export async function verifySparklePublication(
    organizationId: string,
    projectId: string,
    publicationId: string,
    signatures: Array<{ scheme: ManifestScheme; keyId: string; signature: string }>,
): Promise<SparklePublicationDto> {
    const db = getDb();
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

    const provided = new Map(signatures.map((sig) => [`${sig.scheme}:${sig.keyId}`, sig]));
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
                actorUserId: null,
                action: "sparkle.signature_verification_failed",
                targetType: "sparkle_publication",
                targetId: publicationId,
                metadata: {
                    projectId,
                    scheme: requirement.scheme,
                    keyId: requirement.keyId,
                    reason: "SIGNATURE_REQUIRED",
                },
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
                actorUserId: null,
                action: "sparkle.signature_verification_failed",
                targetType: "sparkle_publication",
                targetId: publicationId,
                metadata: {
                    projectId,
                    scheme: requirement.scheme,
                    keyId: requirement.keyId,
                    reason: "SIGNING_KEY_REVOKED",
                },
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
                actorUserId: null,
                action: "sparkle.signature_verification_failed",
                targetType: "sparkle_publication",
                targetId: publicationId,
                metadata: {
                    projectId,
                    scheme: requirement.scheme,
                    keyId: requirement.keyId,
                    reason: "SIGNATURE_INVALID",
                },
            });
            throw ApiError.badRequest("SIGNATURE_INVALID", `${requirement.scheme} 签名无效`);
        }
    }

    for (const requirement of required) {
        const providedSignature = provided.get(`${requirement.scheme}:${requirement.keyId}`)!;
        const suffix = requirement.scheme === "ml-dsa-87" ? "mldsa" : "rsa";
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
        await recordAudit(tx, {
            organizationId,
            actorUserId: null,
            action: "sparkle.signatures_verified",
            targetType: "sparkle_publication",
            targetId: publicationId,
            metadata: { projectId, schemes: required.map((item) => item.scheme) },
        });
        return updated;
    });

    return toPublicationDto(verified);
}

export async function getSparkleOverview(
    userId: string,
    organizationId: string,
    projectId: string,
) {
    await requireProjectRole(userId, organizationId, projectId, "viewer");
    const db = getDb();
    const [rows, versions, files] = await Promise.all([
        db
            .select({
                publication: sparklePublications,
                pointerUpdatedAt: channelSparklePointers.updatedAt,
            })
            .from(sparklePublications)
            .leftJoin(
                channelSparklePointers,
                eq(channelSparklePointers.publicationId, sparklePublications.id),
            )
            .where(eq(sparklePublications.projectId, projectId))
            .orderBy(
                desc(sparklePublications.createdAt),
                desc(sparklePublications.publicationSequence),
            ),
        db
            .select({
                id: releases.id,
                version: releases.version,
                versionCode: releases.versionCode,
            })
            .from(releases)
            .innerJoin(automationPlans, eq(automationPlans.id, releases.id))
            .where(eq(releases.projectId, projectId))
            .orderBy(desc(releases.createdAt), desc(releases.id)),
        db
            .select({
                id: artifacts.id,
                releaseId: artifacts.releaseId,
                releaseVersion: releases.version,
                fileName: artifacts.fileName,
                sha256: artifacts.sha256,
                size: artifacts.size,
                targetId: artifacts.targetId,
                metadataId: sparkleArtifactMetadata.artifactId,
                target: {
                    id: projectTargets.id,
                    platform: projectTargets.platform,
                    arch: projectTargets.arch,
                    packageFormat: projectTargets.packageFormat,
                    delivery: projectTargets.delivery,
                },
            })
            .from(artifacts)
            .innerJoin(releases, eq(artifacts.releaseId, releases.id))
            .innerJoin(automationPlans, eq(automationPlans.id, releases.id))
            .innerJoin(projectTargets, eq(artifacts.targetId, projectTargets.id))
            .leftJoin(sparkleArtifactMetadata, eq(artifacts.id, sparkleArtifactMetadata.artifactId))
            .where(
                and(
                    eq(artifacts.projectId, projectId),
                    eq(projectTargets.platform, "macos"),
                    eq(projectTargets.delivery, "direct"),
                ),
            )
            .orderBy(desc(artifacts.createdAt)),
    ]);
    const now = new Date();
    return {
        publications: rows.map(({ publication, pointerUpdatedAt }) => ({
            ...toPublicationDto(publication),
            pointerUpdatedAt: pointerUpdatedAt?.toISOString() ?? null,
            expired: publication.expiresAt <= now,
        })),
        releases: versions,
        artifacts: files.map(({ metadataId, ...file }) => ({
            ...file,
            configured: metadataId !== null,
        })),
    };
}
