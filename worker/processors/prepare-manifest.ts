import { getDb } from "@/infrastructure/db";
import {
    artifacts,
    channels,
    deltaPatches,
    deployments,
    manifestPublications,
    objectMirrorStates,
    projects,
    projectTargets,
    releaseNotes,
    releasePreparations,
    releases,
    storageMirrors,
} from "@/infrastructure/db/schema";
import { getEnv } from "@/infrastructure/env";
import { getLogger } from "@/infrastructure/http/logger";
import { getMetrics } from "@/infrastructure/metrics";
import { patchObjectKey, publicObjectUrl } from "@/infrastructure/storage/keys";
import {
    getPublicBaseUrl,
    getStorageBucket,
    putObject,
    readObjectStream,
} from "@/infrastructure/storage/s3";
import { recordAudit } from "@/modules/audit/service";
import { isCancellationRequested, updateJobProgress } from "@/modules/jobs/service";
import {
    buildPauseManifest,
    buildReleaseManifest,
    type ManifestPatch,
} from "@/modules/publishing/manifest";
import { and, desc, eq, lt, sql } from "drizzle-orm";
import { createReadStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CancelledJobError, JobError } from "../lib/errors";
import { runProcess } from "../lib/process";
import { downloadWebStreamToFile, hashFile } from "../lib/streams";
import type { WorkerJobContext } from "./verify-artifact";

type ManifestKey = { scheme: "ml-dsa-87" | "rsa-4096"; keyId: string };

function parseKeys(value: unknown): ManifestKey[] {
    if (!Array.isArray(value)) {
        throw new JobError("JOB_PAYLOAD_INVALID", "任务缺少签名密钥", false);
    }
    const keys = value
        .map((item) => item as { scheme?: string; keyId?: string })
        .filter((item) => item.scheme && item.keyId)
        .map((item) => (
            { scheme: item.scheme as ManifestKey["scheme"], keyId: item.keyId! }
        ));
    if (!keys.some((key) => key.scheme === "ml-dsa-87") || !keys.some((key) => key.scheme
                                                                               === "rsa-4096")) {
        throw new JobError("SIGNING_KEYS_MISSING", "缺少两条签名公钥", false);
    }
    return keys;
}

async function loadContext(context: WorkerJobContext) {
    const payload = context.payload;
    const preparationId = String(payload.preparationId ?? "");
    const targetId = String(payload.targetId ?? "");
    const artifactId = payload.artifactId
        ? String(payload.artifactId)
        : null;
    const publicationSequence = Number(payload.publicationSequence);
    if (!preparationId || !targetId || !Number.isInteger(publicationSequence)) {
        throw new JobError("JOB_PAYLOAD_INVALID", "任务缺少准备参数", false);
    }
    const db = getDb();
    const [prep] = await db
        .select()
        .from(releasePreparations)
        .where(and(
            eq(releasePreparations.projectId, context.projectId),
            eq(releasePreparations.id, preparationId),
        ))
        .limit(1);
    if (!prep) {
        throw new JobError("PREPARATION_NOT_FOUND", "发布准备不存在", false);
    }
    if (prep.state === "failed") {
        await db
            .update(releasePreparations)
            .set({
                state: "processing",
                errorCode: null,
                errorMessage: null,
                updatedAt: new Date(),
            })
            .where(and(
                eq(releasePreparations.id, prep.id),
                eq(releasePreparations.state, "failed"),
            ));
        prep.state = "processing";
        prep.errorCode = null;
        prep.errorMessage = null;
    } else if (prep.state !== "processing") {
        throw new JobError("PREPARATION_STATE_INVALID", "发布准备不在处理中", false);
    }
    const [channel] = await db
        .select()
        .from(channels)
        .where(eq(channels.id, prep.channelId))
        .limit(1);
    if (!channel) {
        throw new JobError("CHANNEL_NOT_FOUND", "频道不存在", false);
    }
    const [target] = await db
        .select()
        .from(projectTargets)
        .where(and(
            eq(projectTargets.projectId, context.projectId),
            eq(projectTargets.id, targetId),
        ))
        .limit(1);
    if (!target) {
        throw new JobError("TARGET_NOT_FOUND", "目标不存在", false);
    }
    const [project] = await db
        .select()
        .from(projects)
        .where(eq(projects.id, context.projectId))
        .limit(1);
    if (!project) {
        throw new JobError("PROJECT_NOT_FOUND", "项目不存在", false);
    }
    return { db, prep, channel, target, project, artifactId, publicationSequence };
}

async function loadPatchesForTarget(
    context: WorkerJobContext,
    targetId: string,
    targetArtifact: typeof artifacts.$inferSelect,
    preparationSequence: number,
): Promise<ManifestPatch[]> {
    const { db, channel } = await loadContext(context);
    const baselines = await db
        .select({ deployment: deployments, artifact: artifacts })
        .from(deployments)
        .innerJoin(releases, eq(deployments.releaseId, releases.id))
        .innerJoin(artifacts, and(
            eq(artifacts.releaseId, releases.id),
            eq(artifacts.targetId, targetId),
            eq(artifacts.state, "verified"),
        ))
        .where(and(
            eq(deployments.channelId, channel.id),
            eq(deployments.kind, "release"),
            lt(deployments.sequence, preparationSequence),
        ))
        .orderBy(desc(deployments.sequence))
        .limit(3);

    const patchRows: ManifestPatch[] = [];
    const publicBase = getPublicBaseUrl();
    if (!publicBase) {
        throw new JobError("DOWNLOAD_BASE_URL_MISSING", "S3_PUBLIC_BASE_URL 未配置", false);
    }
    const workDir = await mkdtemp(join(tmpdir(), "apiv3-prep-"));
    try {
        for (const baseline of baselines) {
            if (await isCancellationRequested(context)) {
                throw new CancelledJobError();
            }
            const base = baseline.artifact;
            if (!base.verifiedSha256 || !base.verifiedSize || !base.objectKey) {
                continue;
            }
            const [existing] = await db
                .select()
                .from(deltaPatches)
                .where(and(
                    eq(deltaPatches.baseArtifactId, base.id),
                    eq(deltaPatches.targetArtifactId, targetArtifact.id),
                ))
                .limit(1);
            let patch: typeof deltaPatches.$inferSelect | null = existing ?? null;
            if (patch?.state === "skipped" || patch?.state === "rejected") {
                continue;
            }
            if (!patch) {
                try {
                    patch = await generatePatch({
                        context,
                        base,
                        target: targetArtifact,
                        workDir,
                    });
                } catch (error) {
                    if (error instanceof CancelledJobError) {
                        throw error;
                    }
                    const errorCode =
                        error instanceof JobError
                            ? error.code
                            : "PATCH_GENERATION_FAILED";
                    getLogger().warn(
                        {
                            err: error,
                            jobId: context.jobId,
                            baseArtifactId: base.id,
                            targetArtifactId: targetArtifact.id,
                            errorCode,
                        },
                        "delta patch generation failed; falling back to full artifact download",
                    );
                    await db
                        .insert(deltaPatches)
                        .values({
                            organizationId: context.organizationId,
                            projectId: context.projectId,
                            baseArtifactId: base.id,
                            targetArtifactId: targetArtifact.id,
                            fileName: `${base.verifiedSha256}_${targetArtifact.verifiedSha256}.patch`,
                            declaredSha256: "0".repeat(64),
                            size: 0,
                            source: "generated",
                            state: "rejected",
                            errorCode,
                        })
                        .onConflictDoNothing();
                    continue;
                }
            }
            if (!patch || patch.state !== "verified" || !patch.verifiedSha256 || !patch.objectKey) {
                continue;
            }
            const url = publicObjectUrl(patch.objectKey);
            if (!url) {
                throw new JobError("DOWNLOAD_BASE_URL_MISSING", "S3_PUBLIC_BASE_URL 未配置", false);
            }
            patchRows.push({
                name: patch.fileName,
                sha256: patch.verifiedSha256,
                size: patch.size,
                baseSha256: base.verifiedSha256,
                targetSha256: targetArtifact.verifiedSha256!,
                urls: [url],
            });
        }
    } finally {
        await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
    return patchRows;
}

async function generatePatch(input: {
    context: WorkerJobContext;
    base: typeof artifacts.$inferSelect;
    target: typeof artifacts.$inferSelect;
    workDir: string;
}): Promise<typeof deltaPatches.$inferSelect | null> {
    const { context, base, target, workDir } = input;
    const db = getDb();
    if (!base.verifiedSha256 || !target.verifiedSha256 || !base.objectKey || !target.objectKey) {
        return null;
    }
    if (base.targetId !== target.targetId) {
        return null;
    }
    const fileName = `${base.verifiedSha256}_${target.verifiedSha256}.patch`;
    const maxFileBytes = getEnv().DELTA_MAX_FILE_BYTES;
    if (
        (
            base.verifiedSize ?? 0
        ) > maxFileBytes ||
        (
            target.verifiedSize ?? 0
        ) > maxFileBytes
    ) {
        const [skipped] = await db
            .insert(deltaPatches)
            .values({
                organizationId: context.organizationId,
                projectId: context.projectId,
                baseArtifactId: base.id,
                targetArtifactId: target.id,
                fileName,
                declaredSha256: "0".repeat(64),
                size: 0,
                source: "generated",
                state: "skipped",
                errorCode: "PATCH_SIZE_LIMIT_EXCEEDED",
            })
            .onConflictDoNothing()
            .returning();
        return skipped ?? null;
    }

    const basePath = join(workDir, "base");
    const targetPath = join(workDir, "target");
    const patchPath = join(workDir, fileName);
    const rebuiltPath = join(workDir, "rebuilt");
    await downloadWebStreamToFile(
        await readObjectStream({ key: base.objectKey }),
        basePath,
    );
    await downloadWebStreamToFile(
        await readObjectStream({ key: target.objectKey }),
        targetPath,
    );
    await updateJobProgress({
        jobId: context.jobId,
        generation: context.generation,
        stage: "diffing",
    });
    await runProcess({
        command: getEnv().BSDIFF_PATH,
        args: [basePath, targetPath, patchPath],
        cwd: workDir,
        timeoutMs: 10 * 60_000,
        signal: context.signal,
    });
    const patchStat = await stat(patchPath);
    if (patchStat.size === 0 || patchStat.size > 268_435_456) {
        const [skipped] = await db
            .insert(deltaPatches)
            .values({
                organizationId: context.organizationId,
                projectId: context.projectId,
                baseArtifactId: base.id,
                targetArtifactId: target.id,
                fileName,
                declaredSha256: "0".repeat(64),
                size: 0,
                source: "generated",
                state: "skipped",
                errorCode: "PATCH_SIZE_LIMIT_EXCEEDED",
            })
            .onConflictDoNothing()
            .returning();
        return skipped ?? null;
    }
    const patchHash = await hashFile(patchPath);
    if (target.verifiedSize && target.verifiedSize > 0) {
        getMetrics().deltaPatchRatio.observe(patchStat.size / target.verifiedSize);
    }
    if (patchStat.size >= target.verifiedSize! * 0.8) {
        const [skipped] = await db
            .insert(deltaPatches)
            .values({
                organizationId: context.organizationId,
                projectId: context.projectId,
                baseArtifactId: base.id,
                targetArtifactId: target.id,
                fileName,
                declaredSha256: patchHash,
                verifiedSha256: patchHash,
                size: patchStat.size,
                source: "generated",
                state: "skipped",
                errorCode: "PATCH_NOT_BENEFICIAL",
            })
            .onConflictDoNothing()
            .returning();
        return skipped ?? null;
    }
    await updateJobProgress({
        jobId: context.jobId,
        generation: context.generation,
        stage: "verifying_patch",
    });
    await runProcess({
        command: getEnv().BSPATCH_PATH,
        args: [basePath, rebuiltPath, patchPath],
        cwd: workDir,
        timeoutMs: 10 * 60_000,
        signal: context.signal,
    });
    const rebuiltHash = await hashFile(rebuiltPath);
    if (rebuiltHash !== target.verifiedSha256) {
        throw new JobError("PATCH_VERIFY_FAILED", "补丁重建结果与目标哈希不一致", false);
    }
    const objectKey = patchObjectKey({
        projectId: context.projectId,
        baseSha256: base.verifiedSha256,
        targetSha256: target.verifiedSha256,
        patchSha256: patchHash,
    });
    await putObject({
        bucket: getStorageBucket(),
        key: objectKey,
        body: createReadStream(patchPath),
        contentType: "application/octet-stream",
        contentDisposition: "attachment",
        cacheControl: "public, max-age=31536000, immutable",
        ifNoneMatch: true,
    });
    const [created] = await db
        .insert(deltaPatches)
        .values({
            organizationId: context.organizationId,
            projectId: context.projectId,
            baseArtifactId: base.id,
            targetArtifactId: target.id,
            fileName,
            objectKey,
            declaredSha256: patchHash,
            verifiedSha256: patchHash,
            size: patchStat.size,
            source: "generated",
            state: "verified",
            verifiedAt: new Date(),
        })
        .onConflictDoUpdate({
            target: [
                deltaPatches.baseArtifactId,
                deltaPatches.targetArtifactId,
                deltaPatches.algorithm,
                deltaPatches.formatVersion,
            ],
            set: {
                objectKey,
                declaredSha256: patchHash,
                verifiedSha256: patchHash,
                size: patchStat.size,
                state: "verified",
                verifiedAt: new Date(),
            },
        })
        .returning();
    return created ?? null;
}

async function resolveDownloads(
    context: WorkerJobContext,
    artifact: typeof artifacts.$inferSelect,
): Promise<string[]> {
    if (!artifact.objectKey) {
        throw new JobError("ARTIFACT_MISSING", "产物缺少对象 key", false);
    }
    const globalUrl = publicObjectUrl(artifact.objectKey);
    if (!globalUrl) {
        throw new JobError("DOWNLOAD_BASE_URL_MISSING", "S3_PUBLIC_BASE_URL 未配置", false);
    }
    const db = getDb();
    const mirrors = await db
        .select({ mirror: storageMirrors, state: objectMirrorStates.state })
        .from(storageMirrors)
        .leftJoin(objectMirrorStates, and(
            eq(objectMirrorStates.mirrorId, storageMirrors.id),
            eq(objectMirrorStates.objectKey, artifact.objectKey),
        ))
        .where(and(
            eq(storageMirrors.projectId, context.projectId),
            eq(storageMirrors.enabled, true),
        ))
        .orderBy(storageMirrors.priority);
    const requiredMissing = mirrors.find(
        (row) => row.mirror.required && row.state !== "ready",
    );
    if (requiredMissing) {
        throw new JobError(
            "MIRROR_NOT_READY",
            `必需镜像 ${requiredMissing.mirror.name} 还没有同步完成`,
            false,
        );
    }
    const mirrorUrls = mirrors
        .filter((row) => row.state === "ready")
        .map((row) => `${row.mirror.publicBaseUrl.replace(/\/+$/, "")}/${artifact.objectKey}`);
    return [globalUrl, ...mirrorUrls];
}

export async function processPrepareManifest(
    context: WorkerJobContext,
): Promise<Record<string, unknown>> {
    const preparationId = context.payload.preparationId
        ? String(context.payload.preparationId)
        : null;
    try {
        return await runPrepareManifest(context);
    } catch (error) {
        if (
            preparationId &&
            error instanceof JobError &&
            !error.retryable &&
            error.code !== "PREPARATION_NOT_FOUND" &&
            error.code !== "PREPARATION_STATE_INVALID"
        ) {
            await getDb()
                .update(releasePreparations)
                .set({
                    state: "failed",
                    errorCode: error.code,
                    errorMessage: error.message,
                    updatedAt: new Date(),
                })
                .where(and(
                    eq(releasePreparations.projectId, context.projectId),
                    eq(releasePreparations.id, preparationId),
                    eq(releasePreparations.state, "processing"),
                ))
                .catch(() => undefined);
        }
        throw error;
    }
}

async function runPrepareManifest(
    context: WorkerJobContext,
): Promise<Record<string, unknown>> {
    const keys = parseKeys(context.payload.keys);
    const {
        db,
        prep,
        channel,
        target,
        project,
        artifactId,
        publicationSequence,
    } = await loadContext(context);
    if (prep.kind === "pause") {
        return processPauseManifest(context, keys, prep);
    }
    if (!artifactId) {
        throw new JobError("JOB_PAYLOAD_INVALID", "任务缺少 artifactId", false);
    }
    const [artifact] = await db
        .select()
        .from(artifacts)
        .where(and(
            eq(artifacts.projectId, context.projectId),
            eq(artifacts.id, artifactId),
        ))
        .limit(1);
    if (!artifact || artifact.state !== "verified") {
        throw new JobError("ARTIFACT_NOT_READY", "产物还没有验证完成", false);
    }
    if (artifact.targetId !== target.id) {
        throw new JobError("TARGET_MISMATCH", "产物和目标不匹配", false);
    }
    await updateJobProgress({
        jobId: context.jobId,
        generation: context.generation,
        stage: "baselines",
        progress: 5,
    });
    const [release] = await db
        .select()
        .from(releases)
        .where(eq(releases.id, artifact.releaseId))
        .limit(1);
    if (!release) {
        throw new JobError("RELEASE_NOT_FOUND", "版本不存在", false);
    }
    const downloads = await resolveDownloads(context, artifact);
    const patches = target.patchSupported && artifact.format === "single_file"
        ? await loadPatchesForTarget(
            context,
            target.id,
            artifact,
            prep.deploymentSequence,
        )
        : [];
    await updateJobProgress({
        jobId: context.jobId,
        generation: context.generation,
        stage: "building_manifest",
        progress: 85,
    });
    const [note] = await db
        .select()
        .from(releaseNotes)
        .where(and(
            eq(releaseNotes.releaseId, release.id),
            eq(releaseNotes.locale, project.defaultLocale),
        ))
        .limit(1);
    const now = new Date();
    const expiresAt = new Date(
        now.getTime() + getEnv().MANIFEST_EXPIRY_DAYS * 24 * 60 * 60 * 1000,
    );
    const manifest = buildReleaseManifest({
        deploymentId: prep.deploymentId,
        deploymentSequence: prep.deploymentSequence,
        publicationSequence,
        releaseId: release.id,
        releaseVersion: release.version,
        releaseVersionCode: release.versionCode,
        releaseCreatedAt: release.createdAt,
        channelSlug: channel.slug,
        target: {
            platform: target.platform,
            arch: target.arch,
            packageFormat: target.packageFormat,
            delivery: target.delivery,
        },
        artifact: {
            fileName: artifact.fileName,
            format: artifact.format,
            sha256: artifact.verifiedSha256!,
            size: artifact.verifiedSize!,
        },
        downloads,
        patches,
        keys,
        expiresAt,
        changelog: note?.notesMarkdown ?? release.notes,
        preparedAt: now,
    });
    const objectKey = `manifests/${manifest.sha256}.json`;
    await putObject({
        bucket: getStorageBucket(),
        key: objectKey,
        body: manifest.bytes,
        contentType: "application/json",
        cacheControl: "public, max-age=31536000, immutable",
        ifNoneMatch: true,
    });
    const publication = await db.transaction(async (tx) => {
        const [lockedPrep] = await tx
            .select()
            .from(releasePreparations)
            .where(eq(releasePreparations.id, prep.id))
            .for("update");
        if (!lockedPrep || (
            lockedPrep.state !== "processing" && lockedPrep.state !== "failed"
        )) {
            throw new JobError("PREPARATION_STATE_INVALID", "发布准备不在处理中", false);
        }
        const [created] = await tx
            .insert(manifestPublications)
            .values({
                organizationId: context.organizationId,
                projectId: context.projectId,
                channelId: channel.id,
                targetId: target.id,
                releaseId: release.id,
                preparationId: lockedPrep.id,
                deploymentId: null,
                kind: "release",
                schemaVersion: 1,
                publicationSequence,
                objectKey,
                sha256: manifest.sha256,
                signaturePolicySnapshot: manifest.signaturePolicy,
                expiresAt,
                state: "awaiting_signature",
                source: "prepared",
                createdBy: null,
            })
            .returning();
        if (!created) {
            throw new Error("Failed to create manifest publication");
        }
        const [counts] = await tx
            .select({
                preparedCount: sql<number>`count(*)::int`,
                verifiedCount: sql<number>`count(*) filter (where
                ${manifestPublications.state}
                =
                'verified'
                )
                :
                :
                int`,
            })
            .from(manifestPublications)
            .where(eq(manifestPublications.preparationId, lockedPrep.id));
        const preparedCount = counts?.preparedCount ?? 0;
        const verifiedCount = counts?.verifiedCount ?? 0;
        const nextState = verifiedCount >= lockedPrep.targetCount
            ? "ready"
            : preparedCount >= lockedPrep.targetCount
                ? "awaiting_signature"
                : "processing";
        await tx
            .update(releasePreparations)
            .set({
                readyCount: verifiedCount,
                state: nextState,
                errorCode: null,
                errorMessage: null,
                updatedAt: new Date(),
            })
            .where(eq(releasePreparations.id, lockedPrep.id));
        await recordAudit(tx, {
            organizationId: context.organizationId,
            actorUserId: null,
            action: "manifest.prepared",
            targetType: "manifest_publication",
            targetId: created.id,
            metadata: {
                projectId: context.projectId,
                releaseId: release.id,
                channelId: channel.id,
                sha256: manifest.sha256,
            },
            requestId: null,
        });
        return created;
    });
    await updateJobProgress({
        jobId: context.jobId,
        generation: context.generation,
        stage: "awaiting_signature",
        progress: 100,
    });
    return {
        publicationId: publication.id,
        sha256: publication.sha256,
        objectKey: publication.objectKey,
    };
}

async function processPauseManifest(
    context: WorkerJobContext,
    keys: ManifestKey[],
    prep: typeof releasePreparations.$inferSelect,
): Promise<Record<string, unknown>> {
    const { db, channel, target, publicationSequence, prep: current } = await loadContext(context);
    if (!prep.pauseOfDeploymentId) {
        throw new JobError("PAUSE_SOURCE_MISSING", "暂停准备缺少原部署", false);
    }
    const [sourceDeployment] = await db
        .select()
        .from(deployments)
        .where(eq(deployments.id, prep.pauseOfDeploymentId))
        .limit(1);
    if (!sourceDeployment) {
        throw new JobError("DEPLOYMENT_NOT_FOUND", "原部署不存在", false);
    }
    const now = new Date();
    const expiresAt = new Date(
        now.getTime() + getEnv().MANIFEST_EXPIRY_DAYS * 24 * 60 * 60 * 1000,
    );
    const manifest = buildPauseManifest({
        deploymentId: prep.deploymentId,
        deploymentSequence: prep.deploymentSequence,
        publicationSequence,
        channelSlug: channel.slug,
        target: {
            platform: target.platform,
            arch: target.arch,
            packageFormat: target.packageFormat,
        },
        keys,
        expiresAt,
        preparedAt: now,
    });
    const objectKey = `manifests/${manifest.sha256}.json`;
    await putObject({
        bucket: getStorageBucket(),
        key: objectKey,
        body: manifest.bytes,
        contentType: "application/json",
        cacheControl: "public, max-age=31536000, immutable",
        ifNoneMatch: true,
    });
    const publication = await db.transaction(async (tx) => {
        const [lockedPrep] = await tx
            .select()
            .from(releasePreparations)
            .where(eq(releasePreparations.id, current.id))
            .for("update");
        if (!lockedPrep || (
            lockedPrep.state !== "processing" && lockedPrep.state !== "failed"
        )) {
            throw new JobError("PREPARATION_STATE_INVALID", "发布准备不在处理中", false);
        }
        const [created] = await tx
            .insert(manifestPublications)
            .values({
                organizationId: context.organizationId,
                projectId: context.projectId,
                channelId: channel.id,
                targetId: target.id,
                releaseId: null,
                preparationId: lockedPrep.id,
                deploymentId: null,
                kind: "pause",
                schemaVersion: 1,
                publicationSequence,
                objectKey,
                sha256: manifest.sha256,
                signaturePolicySnapshot: manifest.signaturePolicy,
                expiresAt,
                state: "awaiting_signature",
                source: "pause",
            })
            .returning();
        if (!created) {
            throw new Error("Failed to create pause publication");
        }
        const [counts] = await tx
            .select({
                preparedCount: sql<number>`count(*)::int`,
                verifiedCount: sql<number>`count(*) filter (where
                ${manifestPublications.state}
                =
                'verified'
                )
                :
                :
                int`,
            })
            .from(manifestPublications)
            .where(eq(manifestPublications.preparationId, lockedPrep.id));
        const preparedCount = counts?.preparedCount ?? 0;
        const verifiedCount = counts?.verifiedCount ?? 0;
        const nextState = verifiedCount >= lockedPrep.targetCount
            ? "ready"
            : preparedCount >= lockedPrep.targetCount
                ? "awaiting_signature"
                : "processing";
        await tx
            .update(releasePreparations)
            .set({
                readyCount: verifiedCount,
                state: nextState,
                errorCode: null,
                errorMessage: null,
                updatedAt: new Date(),
            })
            .where(eq(releasePreparations.id, lockedPrep.id));
        return created;
    });
    return {
        publicationId: publication.id,
        sha256: publication.sha256,
        objectKey: publication.objectKey,
    };
}
