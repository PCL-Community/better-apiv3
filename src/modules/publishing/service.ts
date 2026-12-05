import {
    invalidateChannelManifestCache,
    invalidateReleaseNotesCache,
} from "@/infrastructure/cache/public-cache";
import { getDb } from "@/infrastructure/db";
import {
    artifacts,
    channelManifestPointers,
    channels,
    deployments,
    manifestImports,
    manifestPublications,
    objectMirrorStates,
    objectSignatures,
    organizations,
    projects,
    projectTargets,
    releaseNotes,
    releasePreparations,
    releases,
    signingKeys,
    storageMirrors,
    withdrawals,
} from "@/infrastructure/db/schema";
import { getEnv } from "@/infrastructure/env";
import { ApiError } from "@/infrastructure/http/errors";
import { normalizeLocale } from "@/infrastructure/i18n/locales";
import { getMetrics } from "@/infrastructure/metrics";
import { verifyManifestSignature } from "@/infrastructure/signing/manifest";
import {
    getPublicBaseUrl,
    getStorageBucket,
    putObject,
    readObjectBytes,
} from "@/infrastructure/storage/s3";
import { recordAudit, recordAuditSafe } from "@/modules/audit/service";
import { createJob } from "@/modules/jobs/service";
import { requireProjectRole } from "@/modules/projects/service";
import { and, desc, eq, notInArray, sql } from "drizzle-orm";
import { createHash, randomUUID } from "node:crypto";

import { validateImportedManifest } from "./import-validator";
import { ManifestSchema } from "./manifest";
import type {
    DeploymentDto,
    ManifestImportDto,
    PreparationDto,
    PublicationDto,
    ReleaseNoteDto,
} from "./schemas";

async function invalidateProjectChannelCache(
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
    await invalidateChannelManifestCache({
        orgSlug: row.orgSlug,
        projectSlug: row.projectSlug,
        channelSlug,
    });
}

type PreparationRow = typeof releasePreparations.$inferSelect;
type PublicationRow = typeof manifestPublications.$inferSelect;
type DeploymentRow = typeof deployments.$inferSelect;

function toPreparationDto(row: PreparationRow): PreparationDto {
    return {
        id: row.id,
        releaseId: row.releaseId,
        channelId: row.channelId,
        kind: row.kind,
        state: row.state,
        deploymentId: row.deploymentId,
        deploymentSequence: row.deploymentSequence,
        channelRevision: row.channelRevision,
        targetCount: row.targetCount,
        readyCount: row.readyCount,
        errorCode: row.errorCode,
        errorMessage: row.errorMessage,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
    };
}

function toPublicationDto(row: PublicationRow): PublicationDto {
    return {
        id: row.id,
        channelId: row.channelId,
        targetId: row.targetId,
        releaseId: row.releaseId,
        preparationId: row.preparationId,
        deploymentId: row.deploymentId,
        kind: row.kind,
        publicationSequence: row.publicationSequence,
        objectKey: row.objectKey,
        sha256: row.sha256,
        signaturePolicy: row.signaturePolicySnapshot,
        expiresAt: row.expiresAt.toISOString(),
        state: row.state,
        source: row.source,
        verifiedAt: row.verifiedAt?.toISOString() ?? null,
        publishedAt: row.publishedAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
    };
}

function toDeploymentDto(row: DeploymentRow): DeploymentDto {
    return {
        id: row.id,
        channelId: row.channelId,
        releaseId: row.releaseId,
        preparationId: row.preparationId,
        kind: row.kind,
        sequence: row.sequence,
        createdAt: row.createdAt.toISOString(),
    };
}

async function loadRelease(
    projectId: string,
    releaseId: string,
): Promise<typeof releases.$inferSelect> {
    const [release] = await getDb()
        .select()
        .from(releases)
        .where(and(eq(releases.projectId, projectId), eq(releases.id, releaseId)))
        .limit(1);
    if (!release) {
        throw ApiError.notFound("RELEASE_NOT_FOUND", "版本不存在");
    }
    return release;
}

async function loadChannel(
    projectId: string,
    channelId: string,
): Promise<typeof channels.$inferSelect> {
    const [channel] = await getDb()
        .select()
        .from(channels)
        .where(and(eq(channels.projectId, projectId), eq(channels.id, channelId)))
        .limit(1);
    if (!channel) {
        throw ApiError.notFound("CHANNEL_NOT_FOUND", "频道不存在");
    }
    return channel;
}

async function activeSigningKeys(projectId: string) {
    const rows = await getDb()
        .select({
            scheme: signingKeys.scheme,
            keyId: signingKeys.keyId,
        })
        .from(signingKeys)
        .where(and(eq(signingKeys.projectId, projectId), eq(signingKeys.state, "active")))
        .orderBy(desc(signingKeys.createdAt));
    const selected = new Map<string, { scheme: "ml-dsa-87" | "rsa-4096"; keyId: string }>();
    for (const row of rows) {
        if (!selected.has(row.scheme)) {
            selected.set(row.scheme, {
                scheme: row.scheme as "ml-dsa-87" | "rsa-4096",
                keyId: row.keyId,
            });
        }
    }
    if (!selected.has("ml-dsa-87") || !selected.has("rsa-4096")) {
        throw ApiError.conflict(
            "SIGNING_KEYS_MISSING",
            "准备清单前必须为 ML-DSA-87 和 RSA-4096 各登记一把 active 公钥",
        );
    }
    return [selected.get("ml-dsa-87")!, selected.get("rsa-4096")!];
}

export async function listReleasePreparations(
    userId: string,
    organizationId: string,
    projectId: string,
    releaseId: string,
): Promise<PreparationDto[]> {
    await requireProjectRole(userId, organizationId, projectId, "viewer");
    await loadRelease(projectId, releaseId);
    const rows = await getDb()
        .select()
        .from(releasePreparations)
        .where(and(
            eq(releasePreparations.projectId, projectId),
            eq(releasePreparations.releaseId, releaseId),
        ))
        .orderBy(desc(releasePreparations.createdAt));
    return rows.map(toPreparationDto);
}

export async function getReleasePreparation(
    userId: string,
    organizationId: string,
    projectId: string,
    preparationId: string,
): Promise<PreparationDto> {
    await requireProjectRole(userId, organizationId, projectId, "viewer");
    const [row] = await getDb()
        .select()
        .from(releasePreparations)
        .where(and(
            eq(releasePreparations.projectId, projectId),
            eq(releasePreparations.id, preparationId),
        ))
        .limit(1);
    if (!row) {
        throw ApiError.notFound("PREPARATION_NOT_FOUND", "发布准备不存在");
    }
    return toPreparationDto(row);
}

export async function createReleasePreparation(
    userId: string,
    organizationId: string,
    projectId: string,
    releaseId: string,
    channelId: string,
    requestId: string | null,
): Promise<PreparationDto> {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "editor", db);
    await loadRelease(projectId, releaseId);
    await loadChannel(projectId, channelId);
    const keys = await activeSigningKeys(projectId);
    if (!getPublicBaseUrl()) {
        throw ApiError.conflict(
            "DOWNLOAD_BASE_URL_MISSING",
            "S3_PUBLIC_BASE_URL 未配置，无法生成下载地址",
        );
    }

    const directTargets = await db
        .select()
        .from(projectTargets)
        .where(and(
            eq(projectTargets.projectId, projectId),
            eq(projectTargets.delivery, "direct"),
        ));
    if (directTargets.length === 0) {
        throw ApiError.conflict("TARGETS_INCOMPLETE", "项目没有 direct 目标");
    }
    const artifactRows = await db
        .select()
        .from(artifacts)
        .where(eq(artifacts.releaseId, releaseId));
    const verifiedByTarget = new Map(
        artifactRows
            .filter((artifact) => artifact.state === "verified")
            .map((artifact) => [artifact.targetId, artifact]),
    );
    const missingTargets = directTargets.filter((target) => !verifiedByTarget.has(target.id));
    if (missingTargets.length > 0) {
        throw ApiError.conflict(
            "TARGETS_INCOMPLETE",
            `以下 direct 目标还没有已验证产物：${missingTargets.map((target) => target.packageFormat).join(
                ", ")}`,
        );
    }

    return db.transaction(async (tx) => {
        const [lockedChannel] = await tx
            .select()
            .from(channels)
            .where(eq(channels.id, channelId))
            .for("update");
        if (!lockedChannel) {
            throw ApiError.notFound("CHANNEL_NOT_FOUND", "频道不存在");
        }

        const [existing] = await tx
            .select()
            .from(releasePreparations)
            .where(and(
                eq(releasePreparations.releaseId, releaseId),
                eq(releasePreparations.channelId, channelId),
            ))
            .limit(1);
        if (existing?.state === "deployed") {
            throw ApiError.conflict("RELEASE_ALREADY_DEPLOYED", "该版本已部署到此频道");
        }
        if (existing && ["processing", "awaiting_signature", "ready"].includes(existing.state)) {
            return toPreparationDto(existing);
        }

        const [maxDeploymentSequence] = await tx
            .select({
                value: sql<number>`cast(coalesce(max(${deployments.sequence}), 0) as int)`,
            })
            .from(deployments)
            .where(eq(deployments.channelId, channelId));
        const [maxPreparationSequence] = await tx
            .select({
                value: sql<number>`cast(coalesce(max(${releasePreparations.deploymentSequence}), 0) as int)`,
            })
            .from(releasePreparations)
            .where(eq(releasePreparations.channelId, channelId));
        const nextSequence = Math.max(
            maxDeploymentSequence?.value ?? 0,
            maxPreparationSequence?.value ?? 0,
        ) + 1;
        const deploymentId = existing?.deploymentId ?? randomUUID();

        let preparation: PreparationRow;
        if (existing) {
            const [updated] = await tx
                .update(releasePreparations)
                .set({
                    state: "processing",
                    deploymentId,
                    deploymentSequence: nextSequence,
                    channelRevision: lockedChannel.revision,
                    targetCount: directTargets.length,
                    readyCount: 0,
                    errorCode: null,
                    errorMessage: null,
                    updatedAt: new Date(),
                })
                .where(eq(releasePreparations.id, existing.id))
                .returning();
            if (!updated) {
                throw new Error("Failed to reset preparation");
            }
            preparation = updated;
            await tx
                .delete(manifestPublications)
                .where(eq(manifestPublications.preparationId, preparation.id));
        } else {
            const [created] = await tx
                .insert(releasePreparations)
                .values({
                    organizationId,
                    projectId,
                    releaseId,
                    channelId,
                    kind: "release",
                    deploymentId,
                    deploymentSequence: nextSequence,
                    channelRevision: lockedChannel.revision,
                    targetCount: directTargets.length,
                    createdBy: userId,
                })
                .returning();
            if (!created) {
                throw new Error("Failed to create preparation");
            }
            preparation = created;
        }

        await tx
            .update(releases)
            .set({ state: "processing", updatedAt: new Date() })
            .where(eq(releases.id, releaseId));

        for (const target of directTargets) {
            const artifact = verifiedByTarget.get(target.id)!;
            const [maxPublication] = await tx
                .select({
                    value: sql<number>`cast(coalesce(max(${manifestPublications.publicationSequence}), 0) as int)`,
                })
                .from(manifestPublications)
                .where(and(
                    eq(manifestPublications.channelId, channelId),
                    eq(manifestPublications.targetId, target.id),
                ));
            await createJob(tx, {
                organizationId,
                projectId,
                kind: "prepare_manifest",
                createdBy: userId,
                payload: {
                    preparationId: preparation.id,
                    targetId: target.id,
                    artifactId: artifact.id,
                    publicationSequence: (
                                             maxPublication?.value ?? 0
                                         ) + 1,
                    kind: "release",
                    keys,
                },
            });
        }

        await recordAudit(tx, {
            organizationId,
            actorUserId: userId,
            action: "release.preparation_created",
            targetType: "release_preparation",
            targetId: preparation.id,
            metadata: { projectId, releaseId, channelId, keys },
            requestId,
        });
        return toPreparationDto(preparation);
    });
}

export async function createPausePreparation(
    userId: string,
    organizationId: string,
    projectId: string,
    channelId: string,
    requestId: string | null,
): Promise<PreparationDto> {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "maintainer", db);
    const channel = await loadChannel(projectId, channelId);
    if (!channel.currentDeploymentId) {
        throw ApiError.conflict("NO_DEPLOYMENT", "频道当前没有部署，不需要暂停");
    }
    const keys = await activeSigningKeys(projectId);
    if (!getPublicBaseUrl()) {
        throw ApiError.conflict("DOWNLOAD_BASE_URL_MISSING", "S3_PUBLIC_BASE_URL 未配置");
    }
    const [currentDeployment] = await db
        .select()
        .from(deployments)
        .where(and(
            eq(deployments.projectId, projectId),
            eq(deployments.id, channel.currentDeploymentId),
        ))
        .limit(1);
    if (!currentDeployment) {
        throw ApiError.conflict("NO_DEPLOYMENT", "频道当前部署不存在");
    }
    const currentPublications = await db
        .select({ publication: manifestPublications })
        .from(channelManifestPointers)
        .innerJoin(
            manifestPublications,
            eq(channelManifestPointers.publicationId, manifestPublications.id),
        )
        .where(and(
            eq(channelManifestPointers.channelId, channelId),
            eq(manifestPublications.deploymentId, currentDeployment.id),
            eq(manifestPublications.state, "verified"),
        ));
    if (currentPublications.length === 0) {
        throw ApiError.conflict("NO_DEPLOYMENT", "当前部署没有可暂停的清单");
    }

    return db.transaction(async (tx) => {
        const [locked] = await tx
            .select()
            .from(channels)
            .where(eq(channels.id, channelId))
            .for("update");
        if (!locked || locked.currentDeploymentId !== currentDeployment.id) {
            throw ApiError.conflict("DEPLOYMENT_CHANGED", "频道部署已变化，请重试");
        }
        const [maxDeploymentSequence] = await tx
            .select({
                value: sql<number>`cast(coalesce(max(${deployments.sequence}), 0) as int)`,
            })
            .from(deployments)
            .where(eq(deployments.channelId, channelId));
        const [maxPreparationSequence] = await tx
            .select({
                value: sql<number>`cast(coalesce(max(${releasePreparations.deploymentSequence}), 0) as int)`,
            })
            .from(releasePreparations)
            .where(eq(releasePreparations.channelId, channelId));
        const nextSequence = Math.max(
            maxDeploymentSequence?.value ?? 0,
            maxPreparationSequence?.value ?? 0,
        ) + 1;
        const deploymentId = randomUUID();
        const [prep] = await tx
            .insert(releasePreparations)
            .values({
                organizationId,
                projectId,
                releaseId: null,
                channelId,
                kind: "pause",
                deploymentId,
                deploymentSequence: nextSequence,
                channelRevision: locked.revision,
                pauseOfDeploymentId: currentDeployment.id,
                targetCount: currentPublications.length,
                createdBy: userId,
            })
            .returning();
        if (!prep) {
            throw new Error("Failed to create pause preparation");
        }
        for (const { publication } of currentPublications) {
            const [maxPublication] = await tx
                .select({
                    value: sql<number>`cast(coalesce(max(${manifestPublications.publicationSequence}), 0) as int)`,
                })
                .from(manifestPublications)
                .where(and(
                    eq(manifestPublications.channelId, channelId),
                    eq(manifestPublications.targetId, publication.targetId),
                ));
            await createJob(tx, {
                organizationId,
                projectId,
                kind: "prepare_manifest",
                createdBy: userId,
                payload: {
                    preparationId: prep.id,
                    targetId: publication.targetId,
                    publicationSequence: (
                                             maxPublication?.value ?? 0
                                         ) + 1,
                    kind: "pause",
                    keys,
                },
            });
        }
        await recordAudit(tx, {
            organizationId,
            actorUserId: userId,
            action: "channel.pause_preparation_created",
            targetType: "release_preparation",
            targetId: prep.id,
            metadata: { projectId, channelId, deploymentId: currentDeployment.id },
            requestId,
        });
        return toPreparationDto(prep);
    });
}

export async function listPreparationPublications(
    userId: string,
    organizationId: string,
    projectId: string,
    preparationId: string,
): Promise<PublicationDto[]> {
    await requireProjectRole(userId, organizationId, projectId, "viewer");
    const rows = await getDb()
        .select()
        .from(manifestPublications)
        .where(and(
            eq(manifestPublications.projectId, projectId),
            eq(manifestPublications.preparationId, preparationId),
        ))
        .orderBy(manifestPublications.publicationSequence);
    return rows.map(toPublicationDto);
}

export async function getManifestPublication(
    userId: string,
    organizationId: string,
    projectId: string,
    publicationId: string,
): Promise<PublicationDto> {
    await requireProjectRole(userId, organizationId, projectId, "viewer");
    const [row] = await getDb()
        .select()
        .from(manifestPublications)
        .where(and(
            eq(manifestPublications.projectId, projectId),
            eq(manifestPublications.id, publicationId),
        ))
        .limit(1);
    if (!row) {
        throw ApiError.notFound("PUBLICATION_NOT_FOUND", "清单发布记录不存在");
    }
    return toPublicationDto(row);
}

export async function getPublicationContent(
    userId: string,
    organizationId: string,
    projectId: string,
    publicationId: string,
): Promise<{ bytes: Uint8Array; contentType: string; sha256: string }> {
    await requireProjectRole(userId, organizationId, projectId, "viewer");
    const [publication] = await getDb()
        .select()
        .from(manifestPublications)
        .where(and(
            eq(manifestPublications.projectId, projectId),
            eq(manifestPublications.id, publicationId),
        ))
        .limit(1);
    if (!publication) {
        throw ApiError.notFound("PUBLICATION_NOT_FOUND", "清单发布记录不存在");
    }
    return {
        bytes: await readObjectBytes({
            bucket: getStorageBucket(),
            key: publication.objectKey,
        }),
        contentType: "application/json",
        sha256: publication.sha256,
    };
}

export async function submitManifestSignatures(
    userId: string,
    organizationId: string,
    projectId: string,
    publicationId: string,
    signatures: Array<{ scheme: "ml-dsa-87" | "rsa-4096"; keyId: string; signature: string }>,
    requestId: string | null,
): Promise<PublicationDto> {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "maintainer", db);
    const [publication] = await db
        .select()
        .from(manifestPublications)
        .where(and(
            eq(manifestPublications.projectId, projectId),
            eq(manifestPublications.id, publicationId),
        ))
        .limit(1);
    if (!publication) {
        throw ApiError.notFound("PUBLICATION_NOT_FOUND", "清单发布记录不存在");
    }
    if (publication.state === "verified") {
        return toPublicationDto(publication);
    }
    if (publication.state !== "awaiting_signature" && publication.state !== "draft") {
        throw ApiError.conflict("PUBLICATION_NOT_SIGNABLE", "当前清单不能提交签名");
    }

    const bytes = await readObjectBytes({
        bucket: getStorageBucket(),
        key: publication.objectKey,
    });
    const policy = publication.signaturePolicySnapshot as {
        required?: Array<{ scheme: "ml-dsa-87" | "rsa-4096"; keyId: string }>;
    };
    const required = policy.required ?? [];
    if (required.length === 0) {
        throw ApiError.conflict("SIGNATURE_POLICY_INVALID", "清单缺少签名策略");
    }
    const provided = new Map(signatures.map((signature) => [
        `${signature.scheme}:${signature.keyId}`,
        signature,
    ]));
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
                action: "manifest.signature_verification_failed",
                targetType: "manifest_publication",
                targetId: publicationId,
                metadata: {
                    projectId,
                    scheme: requirement.scheme,
                    keyId: requirement.keyId,
                    reason: "SIGNATURE_REQUIRED",
                },
                requestId,
            });
            throw ApiError.conflict(
                "SIGNATURE_REQUIRED",
                `缺少 ${requirement.scheme} 签名`,
            );
        }
        const [key] = await db
            .select()
            .from(signingKeys)
            .where(and(
                eq(signingKeys.projectId, projectId),
                eq(signingKeys.scheme, requirement.scheme),
                eq(signingKeys.keyId, requirement.keyId),
            ))
            .limit(1);
        if (!key || key.state !== "active") {
            metrics.signatureVerificationsTotal.inc({
                scheme: requirement.scheme,
                outcome: "key_invalid",
            });
            await recordAuditSafe(db, {
                organizationId,
                actorUserId: userId,
                action: "manifest.signature_verification_failed",
                targetType: "manifest_publication",
                targetId: publicationId,
                metadata: {
                    projectId,
                    scheme: requirement.scheme,
                    keyId: requirement.keyId,
                    reason: "SIGNING_KEY_REVOKED",
                },
                requestId,
            });
            throw ApiError.conflict("SIGNING_KEY_REVOKED", "签名公钥不存在或不是 active");
        }
        const valid = verifyManifestSignature({
            bytes,
            scheme: requirement.scheme,
            publicKeyDer: key.publicKeyDer,
            signatureBase64: providedSignature.signature,
        });
        if (!valid) {
            metrics.signatureVerificationsTotal.inc({
                scheme: requirement.scheme,
                outcome: "invalid",
            });
            await recordAuditSafe(db, {
                organizationId,
                actorUserId: userId,
                action: "manifest.signature_verification_failed",
                targetType: "manifest_publication",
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

    const verified = await db.transaction(async (tx) => {
        await tx
            .delete(objectSignatures)
            .where(eq(objectSignatures.publicationId, publicationId));
        for (const requirement of required) {
            const providedSignature = provided.get(`${requirement.scheme}:${requirement.keyId}`)!;
            await tx.insert(objectSignatures).values({
                organizationId,
                projectId,
                publicationId,
                scheme: requirement.scheme,
                keyId: requirement.keyId,
                signatureBase64: providedSignature.signature,
            });
            const suffix = requirement.scheme === "ml-dsa-87"
                ? "mldsa"
                : "rsa";
            await putObject({
                bucket: getStorageBucket(),
                key: `signatures/${publication.sha256}.json.${suffix}`,
                body: Buffer.from(providedSignature.signature, "base64"),
                contentType: "application/octet-stream",
                cacheControl: "public, max-age=31536000, immutable",
                ifNoneMatch: true,
            });
            metrics.signatureVerificationsTotal.inc({
                scheme: requirement.scheme,
                outcome: "verified",
            });
        }
        const [updated] = await tx
            .update(manifestPublications)
            .set({
                state: "verified",
                verifiedAt: new Date(),
                publishedAt: publication.kind === "renewal"
                    ? null
                    : new Date(),
            })
            .where(eq(manifestPublications.id, publicationId))
            .returning();
        if (!updated) {
            throw new Error("Failed to update publication");
        }

        if (publication.kind === "renewal") {
            const [oldPointer] = await tx
                .select()
                .from(channelManifestPointers)
                .where(and(
                    eq(channelManifestPointers.channelId, publication.channelId),
                    eq(channelManifestPointers.targetId, publication.targetId),
                ))
                .limit(1);
            if (oldPointer?.publicationId === publication.renewedFromId) {
                await tx
                    .update(channelManifestPointers)
                    .set({ publicationId, updatedAt: new Date() })
                    .where(and(
                        eq(channelManifestPointers.channelId, publication.channelId),
                        eq(channelManifestPointers.targetId, publication.targetId),
                    ));
            }
        } else {
            const [count] = await tx
                .select({ value: sql<number>`count(*)::int` })
                .from(manifestPublications)
                .where(and(
                    eq(manifestPublications.preparationId, publication.preparationId),
                    eq(manifestPublications.state, "verified"),
                ));
            const [prep] = await tx
                .select()
                .from(releasePreparations)
                .where(eq(releasePreparations.id, publication.preparationId))
                .limit(1);
            if (prep) {
                const readyCount = count?.value ?? 0;
                const ready = readyCount >= prep.targetCount;
                await tx
                    .update(releasePreparations)
                    .set({
                        readyCount,
                        state: ready
                            ? "ready"
                            : "awaiting_signature",
                        updatedAt: new Date(),
                    })
                    .where(eq(releasePreparations.id, prep.id));
                if (ready && prep.releaseId) {
                    await tx
                        .update(releases)
                        .set({ state: "ready", updatedAt: new Date() })
                        .where(eq(releases.id, prep.releaseId));
                }
            }
        }

        await recordAudit(tx, {
            organizationId,
            actorUserId: userId,
            action: "manifest.signatures_verified",
            targetType: "manifest_publication",
            targetId: publicationId,
            metadata: { projectId, schemes: required.map((item) => item.scheme) },
            requestId,
        });
        return updated;
    });
    if (publication.kind === "renewal") {
        await invalidateProjectChannelCache(projectId, publication.channelId);
    }
    return toPublicationDto(verified);
}

export async function renewManifestPublication(
    userId: string,
    organizationId: string,
    projectId: string,
    publicationId: string,
    requestId: string | null,
): Promise<PublicationDto> {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "maintainer", db);
    const [publication] = await db
        .select()
        .from(manifestPublications)
        .where(and(
            eq(manifestPublications.projectId, projectId),
            eq(manifestPublications.id, publicationId),
        ))
        .limit(1);
    if (!publication) {
        throw ApiError.notFound("PUBLICATION_NOT_FOUND", "清单发布记录不存在");
    }
    if (publication.state !== "verified") {
        throw ApiError.conflict("PUBLICATION_NOT_RENEWABLE", "只有已验证清单可以续签");
    }

    const bytes = await readObjectBytes({
        bucket: getStorageBucket(),
        key: publication.objectKey,
    });
    const parsed = ManifestSchema.safeParse(JSON.parse(new TextDecoder().decode(bytes)));
    if (!parsed.success) {
        throw ApiError.conflict("MANIFEST_INVALID", "清单内容无法续签");
    }
    const expiresAt = new Date(
        Date.now() + getEnv().MANIFEST_EXPIRY_DAYS * 24 * 60 * 60 * 1000,
    );

    return db.transaction(async (tx) => {
        const [maxPublication] = await tx
            .select({
                value: sql<number>`cast(coalesce(max(${manifestPublications.publicationSequence}), 0) as int)`,
            })
            .from(manifestPublications)
            .where(and(
                eq(manifestPublications.channelId, publication.channelId),
                eq(manifestPublications.targetId, publication.targetId),
            ));
        const nextSequence = (
                                 maxPublication?.value ?? 0
                             ) + 1;
        const next = {
            ...parsed.data,
            expiresAt: expiresAt.toISOString(),
            deployment: {
                ...parsed.data.deployment,
                publicationSequence: nextSequence,
                publishedAt: new Date().toISOString(),
            },
        };
        const nextBytes = new TextEncoder().encode(JSON.stringify(next));
        const sha256 = createHash("sha256").update(nextBytes).digest("hex");
        const objectKey = `manifests/${sha256}.json`;
        await putObject({
            bucket: getStorageBucket(),
            key: objectKey,
            body: nextBytes,
            contentType: "application/json",
            cacheControl: "public, max-age=31536000, immutable",
            ifNoneMatch: true,
        });
        const [created] = await tx
            .insert(manifestPublications)
            .values({
                organizationId,
                projectId,
                channelId: publication.channelId,
                targetId: publication.targetId,
                releaseId: publication.releaseId,
                preparationId: publication.preparationId,
                deploymentId: publication.deploymentId,
                kind: "renewal",
                publicationSequence: nextSequence,
                objectKey,
                sha256,
                signaturePolicySnapshot: parsed.data.signaturePolicy,
                expiresAt,
                state: "awaiting_signature",
                source: "renewal",
                renewedFromId: publication.id,
                createdBy: userId,
            })
            .returning();
        if (!created) {
            throw new Error("Failed to create renewal");
        }
        await recordAudit(tx, {
            organizationId,
            actorUserId: userId,
            action: "manifest.renewal_created",
            targetType: "manifest_publication",
            targetId: created.id,
            metadata: { projectId, renewedFromId: publication.id },
            requestId,
        });
        return toPublicationDto(created);
    });
}

export async function deployRelease(
    userId: string,
    organizationId: string,
    projectId: string,
    channelId: string,
    releaseId: string,
    preparationId: string,
    requestId: string | null,
): Promise<DeploymentDto> {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "maintainer", db);
    const dto = await db.transaction(async (tx) => {
        const [channel] = await tx
            .select()
            .from(channels)
            .where(and(
                eq(channels.projectId, projectId),
                eq(channels.id, channelId),
            ))
            .for("update");
        if (!channel) {
            throw ApiError.notFound("CHANNEL_NOT_FOUND", "频道不存在");
        }
        const [prep] = await tx
            .select()
            .from(releasePreparations)
            .where(and(
                eq(releasePreparations.projectId, projectId),
                eq(releasePreparations.id, preparationId),
            ))
            .limit(1);
        if (!prep || prep.kind !== "release" || prep.releaseId !== releaseId) {
            throw ApiError.notFound("PREPARATION_NOT_FOUND", "发布准备不存在");
        }
        if (prep.state !== "ready") {
            throw ApiError.conflict("PREPARATION_NOT_READY", "发布准备还没有完成签名");
        }
        if (prep.channelId !== channelId) {
            throw ApiError.badRequest("PREPARATION_CHANNEL_MISMATCH", "发布准备不属于该频道");
        }
        if (prep.channelRevision !== channel.revision) {
            await tx
                .update(releasePreparations)
                .set({ state: "stale", errorCode: "PREPARATION_STALE", updatedAt: new Date() })
                .where(eq(releasePreparations.id, prep.id));
            throw ApiError.conflict("PREPARATION_STALE", "频道已变化，请重新准备");
        }
        const publications = await tx
            .select()
            .from(manifestPublications)
            .where(eq(manifestPublications.preparationId, prep.id));
        if (
            publications.length === 0 ||
            publications.length !== prep.targetCount ||
            publications.some((item) => item.state !== "verified")
        ) {
            throw ApiError.conflict("PUBLICATION_NOT_READY", "清单还没有全部验证");
        }
        for (const publication of publications) {
            const [artifact] = await tx
                .select()
                .from(artifacts)
                .where(and(
                    eq(artifacts.releaseId, releaseId),
                    eq(artifacts.targetId, publication.targetId),
                ))
                .limit(1);
            if (!artifact?.objectKey) {
                throw ApiError.conflict("ARTIFACT_MISSING", "清单缺少对应产物");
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
                .where(and(
                    eq(storageMirrors.projectId, projectId),
                    eq(storageMirrors.required, true),
                    eq(storageMirrors.enabled, true),
                ));
            const missing = requiredStates.find((item) => item.state !== "ready");
            if (missing) {
                throw ApiError.conflict(
                    "MIRROR_NOT_READY",
                    `必需镜像 ${missing.mirrorName} 还没有同步完成`,
                );
            }
        }

        const [deployment] = await tx
            .insert(deployments)
            .values({
                id: prep.deploymentId,
                organizationId,
                projectId,
                channelId,
                releaseId,
                preparationId: prep.id,
                kind: "release",
                sequence: prep.deploymentSequence,
                createdBy: userId,
            })
            .returning();
        if (!deployment) {
            throw new Error("Failed to create deployment");
        }
        await tx
            .update(manifestPublications)
            .set({ deploymentId: deployment.id, publishedAt: new Date() })
            .where(eq(manifestPublications.preparationId, prep.id));
        await tx
            .update(channels)
            .set({
                currentDeploymentId: deployment.id,
                revision: sql`${channels.revision} + 1`,
                updatedAt: new Date(),
            })
            .where(eq(channels.id, channelId));
        for (const publication of publications) {
            await tx
                .insert(channelManifestPointers)
                .values({
                    channelId,
                    targetId: publication.targetId,
                    publicationId: publication.id,
                    updatedAt: new Date(),
                })
                .onConflictDoUpdate({
                    target: [channelManifestPointers.channelId, channelManifestPointers.targetId],
                    set: { publicationId: publication.id, updatedAt: new Date() },
                });
        }
        const deployedTargetIds = publications.map((publication) => publication.targetId);
        await tx
            .delete(channelManifestPointers)
            .where(and(
                eq(channelManifestPointers.channelId, channelId),
                notInArray(channelManifestPointers.targetId, deployedTargetIds),
            ));
        await tx
            .update(releasePreparations)
            .set({ state: "deployed", updatedAt: new Date() })
            .where(eq(releasePreparations.id, prep.id));
        await tx
            .update(releases)
            .set({ state: "ready", updatedAt: new Date() })
            .where(eq(releases.id, releaseId));
        await recordAudit(tx, {
            organizationId,
            actorUserId: userId,
            action: "deployment.created",
            targetType: "deployment",
            targetId: deployment.id,
            metadata: { projectId, channelId, releaseId, sequence: deployment.sequence },
            requestId,
        });
        return toDeploymentDto(deployment);
    });
    await invalidateProjectChannelCache(projectId, channelId);
    return dto;
}

export async function listChannelDeployments(
    userId: string,
    organizationId: string,
    projectId: string,
    channelId: string,
): Promise<DeploymentDto[]> {
    await requireProjectRole(userId, organizationId, projectId, "viewer");
    await loadChannel(projectId, channelId);
    const rows = await getDb()
        .select()
        .from(deployments)
        .where(and(
            eq(deployments.projectId, projectId),
            eq(deployments.channelId, channelId),
        ))
        .orderBy(desc(deployments.sequence));
    return rows.map(toDeploymentDto);
}

export async function withdrawDeployment(
    userId: string,
    organizationId: string,
    projectId: string,
    deploymentId: string,
    input: { replacementDeploymentId?: string; pausePreparationId?: string; reason: string },
    requestId: string | null,
): Promise<void> {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "maintainer", db);
    const withdrawnChannelId = await db.transaction(async (tx) => {
        const [deployment] = await tx
            .select()
            .from(deployments)
            .where(and(
                eq(deployments.projectId, projectId),
                eq(deployments.id, deploymentId),
            ))
            .limit(1);
        if (!deployment) {
            throw ApiError.notFound("DEPLOYMENT_NOT_FOUND", "部署不存在");
        }
        const [channel] = await tx
            .select()
            .from(channels)
            .where(eq(channels.id, deployment.channelId))
            .for("update");
        if (!channel || channel.currentDeploymentId !== deployment.id) {
            throw ApiError.conflict("DEPLOYMENT_NOT_CURRENT", "只能撤回当前部署");
        }

        let replacement: DeploymentRow | null = null;
        let pausePrep: PreparationRow | null = null;
        if (input.replacementDeploymentId) {
            const [row] = await tx
                .select()
                .from(deployments)
                .where(and(
                    eq(deployments.projectId, projectId),
                    eq(deployments.id, input.replacementDeploymentId),
                ))
                .limit(1);
            if (!row || row.channelId !== deployment.channelId) {
                throw ApiError.badRequest("REPLACEMENT_INVALID", "替代部署不属于该频道");
            }
            replacement = row;
        } else if (input.pausePreparationId) {
            const [row] = await tx
                .select()
                .from(releasePreparations)
                .where(and(
                    eq(releasePreparations.projectId, projectId),
                    eq(releasePreparations.id, input.pausePreparationId),
                ))
                .limit(1);
            if (
                !row ||
                row.kind !== "pause" ||
                row.state !== "ready" ||
                row.channelId !== deployment.channelId ||
                row.pauseOfDeploymentId !== deployment.id
            ) {
                throw ApiError.conflict("PAUSE_PREPARATION_NOT_READY", "暂停准备还没有完成签名");
            }
            pausePrep = row;
        } else {
            throw ApiError.badRequest("WITHDRAWAL_TARGET_REQUIRED", "缺少替代部署或暂停准备");
        }

        let nextDeploymentId: string | null = null;
        let nextTargetIds: string[] = [];
        if (replacement) {
            const replacementPublications = await tx
                .select()
                .from(manifestPublications)
                .where(and(
                    eq(manifestPublications.deploymentId, replacement.id),
                    eq(manifestPublications.state, "verified"),
                ))
                .orderBy(desc(manifestPublications.publicationSequence));
            const publicationsByTarget = new Map<string, PublicationRow>();
            for (const publication of replacementPublications) {
                if (!publicationsByTarget.has(publication.targetId)) {
                    publicationsByTarget.set(publication.targetId, publication);
                }
            }
            const publications = Array.from(publicationsByTarget.values());
            if (publications.length === 0) {
                throw ApiError.conflict("REPLACEMENT_NOT_READY", "替代部署清单不可用");
            }
            for (const publication of publications) {
                await tx
                    .insert(channelManifestPointers)
                    .values({
                        channelId: deployment.channelId,
                        targetId: publication.targetId,
                        publicationId: publication.id,
                        updatedAt: new Date(),
                    })
                    .onConflictDoUpdate({
                        target: [
                            channelManifestPointers.channelId,
                            channelManifestPointers.targetId,
                        ],
                        set: { publicationId: publication.id, updatedAt: new Date() },
                    });
            }
            nextTargetIds = publications.map((publication) => publication.targetId);
            nextDeploymentId = replacement.id;
        } else if (pausePrep) {
            const publications = await tx
                .select()
                .from(manifestPublications)
                .where(and(
                    eq(manifestPublications.preparationId, pausePrep.id),
                    eq(manifestPublications.state, "verified"),
                ));
            if (publications.length === 0) {
                throw ApiError.conflict("PAUSE_PUBLICATION_NOT_READY", "暂停清单不可用");
            }
            const [pauseDeployment] = await tx
                .insert(deployments)
                .values({
                    id: pausePrep.deploymentId,
                    organizationId,
                    projectId,
                    channelId: deployment.channelId,
                    releaseId: null,
                    preparationId: pausePrep.id,
                    kind: "pause",
                    sequence: pausePrep.deploymentSequence,
                    createdBy: userId,
                })
                .returning();
            if (!pauseDeployment) {
                throw new Error("Failed to create pause deployment");
            }
            for (const publication of publications) {
                await tx
                    .update(manifestPublications)
                    .set({ deploymentId: pauseDeployment.id, publishedAt: new Date() })
                    .where(eq(manifestPublications.id, publication.id));
                await tx
                    .insert(channelManifestPointers)
                    .values({
                        channelId: deployment.channelId,
                        targetId: publication.targetId,
                        publicationId: publication.id,
                        updatedAt: new Date(),
                    })
                    .onConflictDoUpdate({
                        target: [
                            channelManifestPointers.channelId,
                            channelManifestPointers.targetId,
                        ],
                        set: { publicationId: publication.id, updatedAt: new Date() },
                    });
            }
            nextTargetIds = publications.map((publication) => publication.targetId);
            await tx
                .update(releasePreparations)
                .set({ state: "deployed", updatedAt: new Date() })
                .where(eq(releasePreparations.id, pausePrep.id));
            nextDeploymentId = pauseDeployment.id;
        }

        if (nextTargetIds.length > 0) {
            await tx
                .delete(channelManifestPointers)
                .where(and(
                    eq(channelManifestPointers.channelId, deployment.channelId),
                    notInArray(channelManifestPointers.targetId, nextTargetIds),
                ));
        }
        await tx
            .update(channels)
            .set({
                currentDeploymentId: nextDeploymentId,
                revision: sql`${channels.revision} + 1`,
                updatedAt: new Date(),
            })
            .where(eq(channels.id, deployment.channelId));
        await tx.insert(withdrawals).values({
            organizationId,
            projectId,
            channelId: deployment.channelId,
            deploymentId: deployment.id,
            replacementDeploymentId: replacement?.id ?? null,
            pausePreparationId: pausePrep?.id ?? null,
            reason: input.reason,
            createdBy: userId,
        });
        await recordAudit(tx, {
            organizationId,
            actorUserId: userId,
            action: "deployment.withdrawn",
            targetType: "deployment",
            targetId: deployment.id,
            metadata: {
                projectId,
                channelId: deployment.channelId,
                replacementDeploymentId: replacement?.id ?? null,
                pausePreparationId: pausePrep?.id ?? null,
            },
            requestId,
        });
        return deployment.channelId;
    });
    await invalidateProjectChannelCache(projectId, withdrawnChannelId);
}

export async function listReleaseNotes(
    userId: string,
    organizationId: string,
    projectId: string,
    releaseId: string,
): Promise<ReleaseNoteDto[]> {
    await requireProjectRole(userId, organizationId, projectId, "viewer");
    await loadRelease(projectId, releaseId);
    const rows = await getDb()
        .select()
        .from(releaseNotes)
        .where(eq(releaseNotes.releaseId, releaseId));
    return rows.map((row) => (
        {
            releaseId: row.releaseId,
            locale: row.locale,
            notesMarkdown: row.notesMarkdown,
            updatedAt: row.updatedAt.toISOString(),
        }
    ));
}

export async function upsertReleaseNote(
    userId: string,
    organizationId: string,
    projectId: string,
    releaseId: string,
    locale: string,
    notesMarkdown: string,
    requestId: string | null,
): Promise<ReleaseNoteDto> {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "editor", db);
    await loadRelease(projectId, releaseId);
    const [project] = await db
        .select()
        .from(projects)
        .where(eq(projects.id, projectId))
        .limit(1);
    const normalized = normalizeLocale(locale);
    if (!normalized || !project?.supportedLocales.includes(normalized)) {
        throw ApiError.badRequest("LOCALE_NOT_SUPPORTED", "语言不在项目支持范围内");
    }
    const [row] = await db
        .insert(releaseNotes)
        .values({
            releaseId,
            locale: normalized,
            notesMarkdown,
            updatedBy: userId,
        })
        .onConflictDoUpdate({
            target: [releaseNotes.releaseId, releaseNotes.locale],
            set: { notesMarkdown, updatedBy: userId, updatedAt: new Date() },
        })
        .returning();
    if (!row) {
        throw new Error("Failed to save release note");
    }
    if (normalized === project?.defaultLocale) {
        await db
            .update(releases)
            .set({ notes: notesMarkdown, updatedAt: new Date() })
            .where(eq(releases.id, releaseId));
    }
    await recordAudit(db, {
        organizationId,
        actorUserId: userId,
        action: "release.notes_updated",
        targetType: "release",
        targetId: releaseId,
        metadata: { projectId, locale: normalized },
        requestId,
    });
    await invalidateReleaseNotesCache(releaseId);
    return {
        releaseId: row.releaseId,
        locale: row.locale,
        notesMarkdown: row.notesMarkdown,
        updatedAt: row.updatedAt.toISOString(),
    };
}

export async function deleteReleaseNote(
    userId: string,
    organizationId: string,
    projectId: string,
    releaseId: string,
    locale: string,
): Promise<void> {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "editor", db);
    await loadRelease(projectId, releaseId);
    const normalized = normalizeLocale(locale);
    if (!normalized) {
        throw ApiError.badRequest("LOCALE_NOT_SUPPORTED", "语言不合法");
    }
    await db
        .delete(releaseNotes)
        .where(and(
            eq(releaseNotes.releaseId, releaseId),
            eq(releaseNotes.locale, normalized),
        ));
    await invalidateReleaseNotesCache(releaseId);
}

function toManifestImportDto(row: typeof manifestImports.$inferSelect): ManifestImportDto {
    return {
        id: row.id,
        sha256: row.sha256,
        state: row.state,
        channelId: row.channelId,
        targetId: row.targetId,
        objectKey: row.objectKey,
        errors: (
                    row.errors as Array<{ path: string; message: string }>
                ) ?? [],
        createdAt: row.createdAt.toISOString(),
    };
}

export async function listManifestImports(
    userId: string,
    organizationId: string,
    projectId: string,
): Promise<ManifestImportDto[]> {
    await requireProjectRole(userId, organizationId, projectId, "viewer");
    const rows = await getDb()
        .select()
        .from(manifestImports)
        .where(eq(manifestImports.projectId, projectId))
        .orderBy(desc(manifestImports.createdAt));
    return rows.map(toManifestImportDto);
}

export async function createManifestImport(
    userId: string,
    organizationId: string,
    projectId: string,
    input: { channelId: string; targetId: string; manifest: unknown; raw?: string },
    requestId: string | null,
): Promise<ManifestImportDto> {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "editor", db);
    const [channel] = await db
        .select()
        .from(channels)
        .where(and(eq(channels.projectId, projectId), eq(channels.id, input.channelId)))
        .limit(1);
    if (!channel) {
        throw ApiError.notFound("CHANNEL_NOT_FOUND", "频道不存在");
    }
    const [target] = await db
        .select()
        .from(projectTargets)
        .where(and(eq(projectTargets.projectId, projectId), eq(projectTargets.id, input.targetId)))
        .limit(1);
    if (!target) {
        throw ApiError.notFound("TARGET_NOT_FOUND", "目标不存在");
    }

    const raw = input.raw ?? JSON.stringify(input.manifest);
    const bytes = new TextEncoder().encode(raw);
    if (bytes.byteLength > 2 * 1024 * 1024) {
        throw ApiError.badRequest("MANIFEST_TOO_LARGE", "清单不能超过 2 MiB");
    }
    const errors = validateImportedManifest(raw);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const objectKey = `imports/${sha256}.json`;
    if (errors.length === 0) {
        await putObject({
            bucket: getStorageBucket(),
            key: objectKey,
            body: bytes,
            contentType: "application/json",
            cacheControl: "public, max-age=31536000, immutable",
            ifNoneMatch: true,
        });
    }
    const [existing] = await db
        .select()
        .from(manifestImports)
        .where(and(
            eq(manifestImports.projectId, projectId),
            eq(manifestImports.sha256, sha256),
        ))
        .limit(1);
    if (existing) {
        return toManifestImportDto(existing);
    }
    const [row] = await db
        .insert(manifestImports)
        .values({
            organizationId,
            projectId,
            channelId: input.channelId,
            targetId: input.targetId,
            sha256,
            objectKey,
            state: errors.length > 0
                ? "rejected"
                : "validated",
            errors,
            createdBy: userId,
        })
        .returning();
    if (!row) {
        throw new Error("Failed to create manifest import");
    }
    await recordAudit(db, {
        organizationId,
        actorUserId: userId,
        action: "manifest.import_validated",
        targetType: "manifest_import",
        targetId: row.id,
        metadata: { projectId, sha256, state: row.state },
        requestId,
    });
    return toManifestImportDto(row);
}

export async function listVerifiedArtifactsForProject(
    userId: string,
    organizationId: string,
    projectId: string,
) {
    return requireProjectRole(userId, organizationId, projectId, "viewer").then(async () => {
        const rows = await getDb()
            .select({ artifact: artifacts, release: releases })
            .from(artifacts)
            .innerJoin(releases, eq(artifacts.releaseId, releases.id))
            .where(and(
                eq(artifacts.projectId, projectId),
                eq(artifacts.state, "verified"),
            ))
            .orderBy(desc(releases.createdAt));
        return rows.map((row) => (
            {
                id: row.artifact.id,
                releaseId: row.release.id,
                releaseVersion: row.release.version,
                targetId: row.artifact.targetId,
                fileName: row.artifact.fileName,
                sha256: row.artifact.verifiedSha256,
                size: row.artifact.verifiedSize,
            }
        ));
    });
}
