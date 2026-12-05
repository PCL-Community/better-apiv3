import { getDb } from "@/infrastructure/db";
import { artifacts, deltaPatches } from "@/infrastructure/db/schema";
import { getEnv } from "@/infrastructure/env";
import { hasBsdiffMagic } from "@/infrastructure/storage/formats";
import { patchObjectKey } from "@/infrastructure/storage/keys";
import {
    copyObject,
    getStagingBucket,
    headObject,
    readObjectHead,
    readObjectStream,
} from "@/infrastructure/storage/s3";
import { recordAudit } from "@/modules/audit/service";
import { isCancellationRequested, updateJobProgress } from "@/modules/jobs/service";
import { and, eq } from "drizzle-orm";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CancelledJobError, JobError } from "../lib/errors";
import { runProcess } from "../lib/process";
import { downloadWebStreamToFile, hashFile } from "../lib/streams";
import type { WorkerJobContext } from "./verify-artifact";

export async function processVerifyDelta(
    context: WorkerJobContext,
): Promise<Record<string, unknown>> {
    const patchId = String(context.payload.patchId ?? "");
    if (!patchId) {
        throw new JobError("JOB_PAYLOAD_INVALID", "任务缺少 patchId", false);
    }
    const db = getDb();
    const [patch] = await db
        .select()
        .from(deltaPatches)
        .where(
            and(
                eq(deltaPatches.projectId, context.projectId),
                eq(deltaPatches.id, patchId),
            ),
        )
        .limit(1);
    if (!patch) {
        throw new JobError("PATCH_NOT_FOUND", "补丁不存在", false);
    }
    if (patch.state !== "verifying") {
        throw new JobError("PATCH_STATE_INVALID", "补丁不在待校验状态", false);
    }
    if (!patch.stagingKey) {
        throw new JobError("PATCH_STAGING_MISSING", "补丁缺少 staging 对象", false);
    }
    const [base] = await db
        .select()
        .from(artifacts)
        .where(eq(artifacts.id, patch.baseArtifactId))
        .limit(1);
    const [target] = await db
        .select()
        .from(artifacts)
        .where(eq(artifacts.id, patch.targetArtifactId))
        .limit(1);
    if (!base || !target || base.state !== "verified" || target.state !== "verified") {
        throw new JobError("PATCH_BASE_NOT_VERIFIED", "基线或目标产物无法用于补丁校验", false);
    }
    if (
        !base.objectKey ||
        !base.verifiedSha256 ||
        !target.verifiedSha256 ||
        !target.verifiedSize
    ) {
        throw new JobError("PATCH_BASE_NOT_VERIFIED", "基线或目标产物缺少已验证对象", false);
    }
    if (await isCancellationRequested(context)) {
        throw new CancelledJobError();
    }

    const stagingBucket = getStagingBucket();
    const patchHead = await readObjectHead({
        bucket: stagingBucket,
        key: patch.stagingKey,
        bytes: 64,
    });
    if (!hasBsdiffMagic(patchHead)) {
        await rejectPatch(patch.id, "PATCH_FORMAT_INVALID");
        throw new JobError("PATCH_FORMAT_INVALID", "补丁不是 BSDIFF40 格式", false);
    }
    const patchInfo = await headObject({
        bucket: stagingBucket,
        key: patch.stagingKey,
    });
    if (!patchInfo || patchInfo.size !== patch.size) {
        await rejectPatch(patch.id, "PATCH_SIZE_MISMATCH");
        throw new JobError("PATCH_SIZE_MISMATCH", "补丁大小与声明不一致", false);
    }

    const tempDir = await mkdtemp(join(tmpdir(), "better-apiv3-patch-"));
    try {
        await updateJobProgress({
            jobId: context.jobId,
            generation: context.generation,
            stage: "downloading",
            progress: 10,
        });
        const basePath = join(tempDir, "base.bin");
        const patchPath = join(tempDir, "patch.bin");
        const targetPath = join(tempDir, "target.bin");
        await downloadWebStreamToFile(
            await readObjectStream({ key: base.objectKey }),
            basePath,
        );
        await downloadWebStreamToFile(
            await readObjectStream({
                bucket: stagingBucket,
                key: patch.stagingKey,
            }),
            patchPath,
        );
        const patchHash = await hashFile(patchPath);
        if (patchHash !== patch.declaredSha256) {
            await rejectPatch(patch.id, "PATCH_HASH_MISMATCH");
            throw new JobError("PATCH_HASH_MISMATCH", "补丁 SHA-256 与声明不一致", false);
        }
        if (await isCancellationRequested(context)) {
            throw new CancelledJobError();
        }
        await updateJobProgress({
            jobId: context.jobId,
            generation: context.generation,
            stage: "applying_patch",
            progress: 50,
        });
        try {
            await runProcess({
                command: getEnv().BSPATCH_PATH,
                args: [basePath, targetPath, patchPath],
                cwd: tempDir,
                timeoutMs: 20 * 60_000,
                maxOutputBytes: 64 * 1024,
            });
        } catch (error) {
            await rejectPatch(patch.id, "BSPATCH_FAILED");
            throw new JobError(
                "BSPATCH_FAILED",
                error instanceof Error
                    ? error.message
                    : "bspatch 执行失败",
                false,
            );
        }
        const actual = await hashFile(targetPath);
        if (actual !== target.verifiedSha256) {
            await rejectPatch(patch.id, "PATCH_TARGET_HASH_MISMATCH");
            throw new JobError(
                "PATCH_TARGET_HASH_MISMATCH",
                "补丁重建结果与目标产物哈希不一致",
                false,
            );
        }
        await updateJobProgress({
            jobId: context.jobId,
            generation: context.generation,
            stage: "promoting",
            progress: 90,
        });
        const objectKey = patchObjectKey({
            baseSha256: base.verifiedSha256,
            targetSha256: target.verifiedSha256,
        });
        const existing = await headObject({ key: objectKey });
        if (!existing) {
            await copyObject({
                sourceBucket: stagingBucket,
                sourceKey: patch.stagingKey,
                destinationKey: objectKey,
                contentType: "application/octet-stream",
                contentDisposition: "attachment",
                cacheControl: "public, max-age=31536000, immutable",
            });
        }
        await db.transaction(async (tx) => {
            await tx
                .update(deltaPatches)
                .set({
                    state: "verified",
                    objectKey,
                    verifiedSha256: patchHash,
                    verifiedAt: new Date(),
                    errorCode: null,
                    updatedAt: new Date(),
                })
                .where(eq(deltaPatches.id, patch.id));
            await recordAudit(tx, {
                organizationId: patch.organizationId,
                actorUserId: null,
                action: "delta_patch.verified",
                targetType: "delta_patch",
                targetId: patch.id,
                metadata: {
                    projectId: patch.projectId,
                    baseArtifactId: base.id,
                    targetArtifactId: target.id,
                    sha256: patchHash,
                },
            });
        });
        return { patchId: patch.id, objectKey, sha256: patchHash };
    } finally {
        await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    }
}

async function rejectPatch(id: string, code: string): Promise<void> {
    await getDb()
        .update(deltaPatches)
        .set({ state: "rejected", errorCode: code, updatedAt: new Date() })
        .where(eq(deltaPatches.id, id));
}
