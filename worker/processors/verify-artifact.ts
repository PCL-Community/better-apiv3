import { getDb } from "@/infrastructure/db";
import { artifacts, projectTargets, releases } from "@/infrastructure/db/schema";
import { detectArtifactFormat, validateArtifactFormat } from "@/infrastructure/storage/formats";
import { publishedArtifactKey } from "@/infrastructure/storage/keys";
import {
    copyObject,
    deleteObject,
    getStagingBucket,
    headObject,
    readObjectHead,
    readObjectStream,
} from "@/infrastructure/storage/s3";
import { recordAudit } from "@/modules/audit/service";
import { isCancellationRequested, updateJobProgress } from "@/modules/jobs/service";
import { enqueueMirrorSync } from "@/modules/mirrors/sync";
import { and, eq } from "drizzle-orm";

import { CancelledJobError, JobError } from "../lib/errors";
import { hashWebStream } from "../lib/streams";

export type WorkerJobContext = {
    jobId: string;
    generation: number;
    workerId: string;
    projectId: string;
    organizationId: string;
    payload: Record<string, unknown>;
    signal?: AbortSignal;
};

export async function processVerifyArtifact(
    context: WorkerJobContext,
): Promise<Record<string, unknown>> {
    const artifactId = String(context.payload.artifactId ?? "");
    if (!artifactId) {
        throw new JobError("JOB_PAYLOAD_INVALID", "任务缺少 artifactId", false);
    }
    const db = getDb();
    const [row] = await db
        .select({ artifact: artifacts, target: projectTargets, release: releases })
        .from(artifacts)
        .innerJoin(projectTargets, eq(artifacts.targetId, projectTargets.id))
        .innerJoin(releases, eq(artifacts.releaseId, releases.id))
        .where(
            and(
                eq(artifacts.projectId, context.projectId),
                eq(artifacts.id, artifactId),
            ),
        )
        .limit(1);
    if (!row) {
        throw new JobError("ARTIFACT_NOT_FOUND", "产物不存在", false);
    }
    const { artifact, target, release } = row;
    if (artifact.state !== "verifying") {
        throw new JobError("ARTIFACT_STATE_INVALID", "产物不在待校验状态", false);
    }
    if (!artifact.stagingKey) {
        throw new JobError("ARTIFACT_STAGING_MISSING", "产物缺少 staging 对象", false);
    }

    const stagingBucket = getStagingBucket();
    if (await isCancellationRequested(context)) {
        await rejectArtifact(artifact.id, "JOB_CANCELLED", stagingBucket, artifact.stagingKey);
        throw new CancelledJobError();
    }
    await updateJobProgress({
        jobId: context.jobId,
        generation: context.generation,
        stage: "reading_format",
        progress: 5,
    });

    const head = await readObjectHead({
        bucket: stagingBucket,
        key: artifact.stagingKey,
        bytes: 512,
    });
    const format = detectArtifactFormat(artifact.fileName, head);
    if (!format) {
        await rejectArtifact(artifact.id, "FORMAT_UNKNOWN", stagingBucket, artifact.stagingKey);
        throw new JobError("FORMAT_UNKNOWN", "无法识别产物格式", false);
    }
    const formatError = validateArtifactFormat(target.packageFormat, format);
    if (formatError) {
        await rejectArtifact(artifact.id, "FORMAT_UNSUPPORTED", stagingBucket, artifact.stagingKey);
        throw new JobError("FORMAT_UNSUPPORTED", formatError, false);
    }
    if (format !== artifact.format) {
        await rejectArtifact(artifact.id, "FORMAT_MISMATCH", stagingBucket, artifact.stagingKey);
        throw new JobError("FORMAT_MISMATCH", "声明格式与实际格式不一致", false);
    }

    const stagingInfo = await headObject({
        bucket: stagingBucket,
        key: artifact.stagingKey,
    });
    if (!stagingInfo) {
        throw new JobError("STAGING_OBJECT_MISSING", "staging 对象不存在", true);
    }
    if (stagingInfo.size !== artifact.declaredSize) {
        await rejectArtifact(artifact.id, "SIZE_MISMATCH", stagingBucket, artifact.stagingKey);
        throw new JobError("SIZE_MISMATCH", "实际大小与声明大小不一致", false);
    }

    await updateJobProgress({
        jobId: context.jobId,
        generation: context.generation,
        stage: "hashing",
        progress: 10,
    });
    const stream = await readObjectStream({
        bucket: stagingBucket,
        key: artifact.stagingKey,
    });
    const hashed = await hashWebStream(stream, (read) => {
        const percent = 10 + Math.min(
            75,
            Math.floor((
                           read / artifact.declaredSize
                       ) * 75),
        );
        void updateJobProgress({
            jobId: context.jobId,
            generation: context.generation,
            stage: "hashing",
            progress: percent,
        }).catch(() => undefined);
    });
    if (hashed.size !== artifact.declaredSize) {
        await rejectArtifact(artifact.id, "SIZE_MISMATCH", stagingBucket, artifact.stagingKey);
        throw new JobError("SIZE_MISMATCH", "实际大小与声明大小不一致", false);
    }
    if (hashed.sha256 !== artifact.declaredSha256) {
        await rejectArtifact(artifact.id, "HASH_MISMATCH", stagingBucket, artifact.stagingKey);
        throw new JobError("HASH_MISMATCH", "SHA-256 与声明不一致", false);
    }

    if (await isCancellationRequested(context)) {
        await rejectArtifact(artifact.id, "JOB_CANCELLED", stagingBucket, artifact.stagingKey);
        throw new CancelledJobError();
    }
    await updateJobProgress({
        jobId: context.jobId,
        generation: context.generation,
        stage: "promoting",
        progress: 90,
    });
    const objectKey = publishedArtifactKey({
        projectId: artifact.projectId,
        sha256: hashed.sha256,
        fileName: artifact.fileName,
    });
    const existing = await headObject({ key: objectKey });
    if (existing && existing.size !== hashed.size) {
        await rejectArtifact(
            artifact.id,
            "PUBLISHED_OBJECT_CONFLICT",
            stagingBucket,
            artifact.stagingKey,
        );
        throw new JobError("PUBLISHED_OBJECT_CONFLICT", "发布区已有同名但大小不同的对象", false);
    }
    if (!existing) {
        await copyObject({
            sourceBucket: stagingBucket,
            sourceKey: artifact.stagingKey,
            destinationKey: objectKey,
            contentType: "application/octet-stream",
            contentDisposition: "attachment",
            cacheControl: "public, max-age=31536000, immutable",
            copySourceIfMatch: stagingInfo.etag ?? undefined,
        });
    }

    const now = new Date();
    await db.transaction(async (tx) => {
        await tx
            .update(artifacts)
            .set({
                state: "verified",
                objectKey,
                verifiedSha256: hashed.sha256,
                verifiedSize: hashed.size,
                verifiedAt: now,
                errorCode: null,
                updatedAt: now,
            })
            .where(eq(artifacts.id, artifact.id));
        await enqueueMirrorSync(tx, {
            organizationId: artifact.organizationId,
            projectId: artifact.projectId,
            objectKey,
            objectSize: hashed.size,
            objectSha256: hashed.sha256,
            createdBy: artifact.createdBy,
        });
        await recordAudit(tx, {
            organizationId: artifact.organizationId,
            actorUserId: null,
            action: "artifact.verified",
            targetType: "artifact",
            targetId: artifact.id,
            metadata: {
                projectId: artifact.projectId,
                releaseId: release.id,
                targetId: target.id,
                sha256: hashed.sha256,
                size: hashed.size,
            },
        });
    });
    await deleteObject({ bucket: stagingBucket, key: artifact.stagingKey }).catch(() => undefined);

    return {
        artifactId: artifact.id,
        objectKey,
        sha256: hashed.sha256,
        size: hashed.size,
    };
}

async function rejectArtifact(
    id: string,
    code: string,
    stagingBucket: string,
    stagingKey: string,
): Promise<void> {
    await getDb()
        .update(artifacts)
        .set({
            state: "rejected",
            errorCode: code,
            updatedAt: new Date(),
        })
        .where(eq(artifacts.id, id));
    await deleteObject({ bucket: stagingBucket, key: stagingKey }).catch(() => undefined);
}
