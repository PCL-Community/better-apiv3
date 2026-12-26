import { getDb } from "@/infrastructure/db";
import { artifacts, deltaPatches, repoPackages, uploadSessions } from "@/infrastructure/db/schema";
import { getEnv } from "@/infrastructure/env";
import { ApiError } from "@/infrastructure/http/errors";
import { getLogger } from "@/infrastructure/http/logger";
import { getMetrics } from "@/infrastructure/metrics";
import { stagingKey as buildStagingKey } from "@/infrastructure/storage/keys";
import {
    abortMultipartUpload,
    completeMultipartUpload,
    createMultipartUpload,
    deleteObject,
    getStagingBucket,
    isStorageConfigured,
    listObjects,
    presignUploadParts,
} from "@/infrastructure/storage/s3";

import { recordAudit } from "@/modules/audit/service";
import { createJob } from "@/modules/jobs/service";
import { requireProjectRole } from "@/modules/projects/service";
import type { z } from "@hono/zod-openapi";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { CompleteUploadSchema, CreateUploadSessionSchema, UploadSessionDto } from "./schemas";

type CompleteUploadInput = z.infer<typeof CompleteUploadSchema>;
type CreateUploadSessionInput = z.infer<typeof CreateUploadSessionSchema>;

function toSessionDto(session: typeof uploadSessions.$inferSelect): UploadSessionDto {
    return {
        id: session.id,
        purpose: session.purpose,
        state: session.state,
        fileName: session.fileName,
        size: session.declaredSize,
        sha256: session.declaredSha256,
        partSize: session.partSize,
        partCount: session.partCount,
        expiresAt: session.expiresAt.toISOString(),
        createdAt: session.createdAt.toISOString(),
    };
}

function storageUnavailable(): never {
    throw ApiError.unavailable("STORAGE_UNAVAILABLE", "对象存储暂时不可用");
}

async function describeUploadSession(session: typeof uploadSessions.$inferSelect) {
    const env = getEnv();
    return {
        session: toSessionDto(session),
        upload: {
            mode: env.UPLOAD_MODE,
            uploadId: session.multipartUploadId,
            parts: session.multipartUploadId
                ? await presignUploadParts({
                    bucket: session.stagingBucket,
                    key: session.stagingKey,
                    uploadId: session.multipartUploadId,
                    partNumbers: Array.from(
                        { length: session.partCount },
                        (_, index) => index + 1,
                    ),
                    expiresIn: env.UPLOAD_URL_TTL_SECONDS,
                })
                : [],
        },
    };
}

export async function createUploadSession(input: {
    userId: string;
    organizationId: string;
    projectId: string;
    body: CreateUploadSessionInput;
    requestId: string | null;
}) {
    const db = getDb();
    await requireProjectRole(input.userId, input.organizationId, input.projectId, "editor", db);
    if (!isStorageConfigured()) {
        storageUnavailable();
    }

    const env = getEnv();
    const partSize = env.UPLOAD_PART_SIZE_BYTES;
    const purpose = input.body.purpose;

    let fileName: string;
    let size: number;
    let sha256: string;
    let artifactId: string | null = null;
    let patchId: string | null = null;
    let repoPackageId: string | null = null;

    if (purpose === "artifact") {
        const [artifact] = await db
            .select()
            .from(artifacts)
            .where(
                and(
                    eq(artifacts.organizationId, input.organizationId),
                    eq(artifacts.projectId, input.projectId),
                    eq(artifacts.id, input.body.artifactId!),
                ),
            )
            .limit(1);
        if (!artifact) {
            throw ApiError.notFound("ARTIFACT_NOT_FOUND", "产物不存在");
        }
        if (artifact.state !== "pending_upload" && artifact.state !== "rejected") {
            throw ApiError.conflict("ARTIFACT_NOT_UPLOADABLE", "产物已经上传或正在验证");
        }
        fileName = artifact.fileName;
        size = artifact.declaredSize;
        sha256 = artifact.declaredSha256;
        artifactId = artifact.id;
    } else if (purpose === "patch") {
        const [patch] = await db
            .select()
            .from(deltaPatches)
            .where(
                and(
                    eq(deltaPatches.organizationId, input.organizationId),
                    eq(deltaPatches.projectId, input.projectId),
                    eq(deltaPatches.id, input.body.patchId!),
                ),
            )
            .limit(1);
        if (!patch) {
            throw ApiError.notFound("PATCH_NOT_FOUND", "补丁不存在");
        }
        if (patch.state !== "pending_upload" && patch.state !== "rejected") {
            throw ApiError.conflict("PATCH_NOT_UPLOADABLE", "补丁已经上传或正在验证");
        }
        fileName = patch.fileName;
        size = patch.size;
        sha256 = patch.declaredSha256;
        patchId = patch.id;
    } else {
        const [repoPkg] = await db
            .select()
            .from(repoPackages)
            .where(
                and(
                    eq(repoPackages.organizationId, input.organizationId),
                    eq(repoPackages.projectId, input.projectId),
                    eq(repoPackages.id, input.body.repoPackageId!),
                ),
            )
            .limit(1);
        if (!repoPkg) {
            throw ApiError.notFound("REPO_PACKAGE_NOT_FOUND", "仓库软件包不存在");
        }
        if (repoPkg.state !== "pending_upload" && repoPkg.state !== "rejected") {
            throw ApiError.conflict("REPO_PACKAGE_NOT_UPLOADABLE", "仓库软件包已上传或正在验证");
        }
        fileName = repoPkg.fileName;
        size = repoPkg.declaredSize;
        sha256 = repoPkg.declaredSha256;
        repoPackageId = repoPkg.id;
    }

    const existing = await db
        .select()
        .from(uploadSessions)
        .where(
            and(
                eq(uploadSessions.projectId, input.projectId),
                ...(
                    artifactId
                        ? [eq(uploadSessions.artifactId, artifactId)]
                        : patchId
                            ? [eq(uploadSessions.patchId, patchId)]
                            : [eq(uploadSessions.repoPackageId, repoPackageId!)]
                ),
                sql`${uploadSessions.state}
                IN ('created', 'uploading', 'completing')`,
            ),
        )
        .limit(1);
    const active = existing[0] && existing[0].expiresAt > new Date()
        ? existing[0]
        : null;
    if (existing[0] && !active) {
        const [expired] = await db
            .update(uploadSessions)
            .set({ state: "expired", updatedAt: new Date() })
            .where(
                and(
                    eq(uploadSessions.id, existing[0].id),
                    sql`${uploadSessions.state}
                    IN ('created', 'uploading', 'completing')`,
                    sql`${uploadSessions.expiresAt}
                    <= now()`,
                ),
            )
            .returning();
        if (expired) {
            if (expired.multipartUploadId) {
                await abortMultipartUpload({
                    bucket: expired.stagingBucket,
                    key: expired.stagingKey,
                    uploadId: expired.multipartUploadId,
                });
            }
            await deleteObject({
                bucket: expired.stagingBucket,
                key: expired.stagingKey,
            }).catch(() => undefined);
        }
    }
    if (active) {
        if (active.state === "completing") {
            throw ApiError.conflict("UPLOAD_IN_PROGRESS", "上传会话正在完成中，请稍后重试");
        }
        return describeUploadSession(active);
    }

    const partCount = Math.max(1, Math.ceil(size / partSize));
    if (partCount > 64) {
        throw ApiError.badRequest("UPLOAD_TOO_LARGE", "文件超过单次上传的分片上限");
    }

    const [activeSessionCount] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(uploadSessions)
        .where(
            and(
                eq(uploadSessions.projectId, input.projectId),
                sql`${uploadSessions.state}
                IN ('created', 'uploading', 'completing')`,
                sql`${uploadSessions.expiresAt}
                > now()`,
            ),
        );
    if ((
            activeSessionCount?.count ?? 0
        ) >= env.UPLOAD_MAX_ACTIVE_SESSIONS_PER_PROJECT) {
        throw ApiError.tooManyRequests("当前项目的并发上传会话数已达上限，请稍后重试", 30);
    }

    const [storageUsage] = await db
        .select({
            bytes: sql<number>`coalesce(sum(
            ${artifacts.verifiedSize}
            ),
            0
            )
            :
            :
            bigint`,
        })
        .from(artifacts)
        .where(and(eq(artifacts.projectId, input.projectId), eq(artifacts.state, "verified")));
    const [repoStorageUsage] = await db
        .select({
            bytes: sql<number>`coalesce(sum(
            ${repoPackages.verifiedSize}
            ),
            0
            )
            :
            :
            bigint`,
        })
        .from(repoPackages)
        .where(and(
            eq(repoPackages.projectId, input.projectId),
            sql`${repoPackages.state}
            IN ('verified', 'retired')`,
        ));
    const currentBytes = Number(storageUsage?.bytes ?? 0) + Number(repoStorageUsage?.bytes ?? 0);
    if (currentBytes + size > env.PROJECT_MAX_STORAGE_BYTES) {
        throw new ApiError(413, "PROJECT_STORAGE_QUOTA_EXCEEDED", "项目存储配额已满");
    }

    const sessionId = crypto.randomUUID();
    const stagingKey = buildStagingKey({
        organizationId: input.organizationId,
        projectId: input.projectId,
        sessionId,
    });
    const stagingBucket = getStagingBucket();
    let multipartUploadId: string | null = null;
    if (env.UPLOAD_MODE === "presigned") {
        try {
            multipartUploadId = await createMultipartUpload({
                bucket: stagingBucket,
                key: stagingKey,
                contentType: "application/octet-stream",
                metadata: {
                    "organization-id": input.organizationId,
                    "project-id": input.projectId,
                    "session-id": sessionId,
                },
            });
        } catch (error) {
            getLogger().error({ err: error }, "failed to create multipart upload");
            storageUnavailable();
        }
    }

    let created: typeof uploadSessions.$inferSelect;
    try {
        created = await db.transaction(async (tx) => {
            const [session] = await tx
                .insert(uploadSessions)
                .values({
                    id: sessionId,
                    organizationId: input.organizationId,
                    projectId: input.projectId,
                    purpose,
                    artifactId,
                    patchId,
                    repoPackageId,
                    fileName,
                    declaredSize: size,
                    declaredSha256: sha256,
                    stagingBucket,
                    stagingKey,
                    multipartUploadId,
                    partSize,
                    partCount,
                    expiresAt: new Date(Date.now() + env.UPLOAD_SESSION_TTL_SECONDS * 1000),
                    createdBy: input.userId,
                })
                .returning();
            if (!session) {
                throw new Error("Failed to create upload session");
            }
            await recordAudit(tx, {
                organizationId: input.organizationId,
                actorUserId: input.userId,
                action: "upload.session_created",
                targetType: "upload_session",
                targetId: session.id,
                metadata: {
                    projectId: input.projectId,
                    purpose,
                    fileName,
                    declaredSize: size,
                },
                requestId: input.requestId,
            });
            return session;
        });
    } catch (error) {
        if (multipartUploadId) {
            await abortMultipartUpload({
                bucket: stagingBucket,
                key: stagingKey,
                uploadId: multipartUploadId,
            });
        }
        throw error;
    }
    getMetrics().uploadSessionsCreatedTotal.inc({ purpose });
    return describeUploadSession(created);
}

export async function getUploadSession(
    userId: string,
    organizationId: string,
    projectId: string,
    sessionId: string,
) {
    await requireProjectRole(userId, organizationId, projectId, "viewer");
    const [session] = await getDb()
        .select()
        .from(uploadSessions)
        .where(
            and(
                eq(uploadSessions.organizationId, organizationId),
                eq(uploadSessions.projectId, projectId),
                eq(uploadSessions.id, sessionId),
            ),
        )
        .limit(1);
    if (!session) {
        throw ApiError.notFound("UPLOAD_SESSION_NOT_FOUND", "上传会话不存在");
    }
    return session;
}

export async function getUploadPartUrls(input: {
    userId: string;
    organizationId: string;
    projectId: string;
    sessionId: string;
    partNumbers: number[];
}) {
    await requireProjectRole(input.userId, input.organizationId, input.projectId, "editor");
    const session = await getUploadSession(
        input.userId,
        input.organizationId,
        input.projectId,
        input.sessionId,
    );
    if (session.state !== "created" && session.state !== "uploading") {
        throw ApiError.conflict("UPLOAD_SESSION_NOT_ACTIVE", "上传会话已结束");
    }
    if (session.expiresAt <= new Date()) {
        throw ApiError.conflict("UPLOAD_SESSION_EXPIRED", "上传会话已过期");
    }
    if (
        input.partNumbers.some(
            (partNumber) =>
                !Number.isInteger(partNumber) ||
                partNumber < 1 ||
                partNumber > session.partCount,
        )
    ) {
        throw ApiError.badRequest("UPLOAD_PARTS_INVALID", "分片编号超出范围");
    }
    if (!session.multipartUploadId) {
        return [];
    }
    return presignUploadParts({
        bucket: session.stagingBucket,
        key: session.stagingKey,
        uploadId: session.multipartUploadId,
        partNumbers: input.partNumbers,
        expiresIn: getEnv().UPLOAD_URL_TTL_SECONDS,
    });
}

export async function completeUploadSession(input: {
    userId: string;
    organizationId: string;
    projectId: string;
    sessionId: string;
    body: CompleteUploadInput;
    requestId: string | null;
}) {
    const db = getDb();
    await requireProjectRole(input.userId, input.organizationId, input.projectId, "editor", db);

    // Phase 1: Validate and atomically transition session to "completing" in a short transaction.
    const claimed = await db.transaction(async (tx) => {
        const [session] = await tx
            .select()
            .from(uploadSessions)
            .where(
                and(
                    eq(uploadSessions.organizationId, input.organizationId),
                    eq(uploadSessions.projectId, input.projectId),
                    eq(uploadSessions.id, input.sessionId),
                ),
            )
            .for("update")
            .limit(1);
        if (!session) {
            throw ApiError.notFound("UPLOAD_SESSION_NOT_FOUND", "上传会话不存在");
        }
        if (session.state === "completed") {
            throw ApiError.conflict("UPLOAD_ALREADY_COMPLETED", "上传会话已经完成");
        }
        if (session.state === "completing") {
            throw ApiError.conflict("UPLOAD_IN_PROGRESS", "上传会话正在完成中，请稍后重试");
        }
        if (session.state !== "created" && session.state !== "uploading") {
            throw ApiError.conflict("UPLOAD_SESSION_NOT_ACTIVE", "上传会话已结束");
        }
        if (session.expiresAt <= new Date()) {
            throw ApiError.conflict("UPLOAD_SESSION_EXPIRED", "上传会话已过期");
        }
        if (session.multipartUploadId) {
            if (!input.body.parts) {
                throw ApiError.badRequest("UPLOAD_PARTS_REQUIRED", "缺少分片 ETag 列表");
            }
            const parts = input.body.parts;
            const partNumbers = new Set(parts.map((part) => part.partNumber));
            if (partNumbers.size !== parts.length) {
                throw ApiError.badRequest("UPLOAD_PARTS_INVALID", "分片编号重复");
            }
            if (parts.length !== session.partCount) {
                throw ApiError.badRequest("UPLOAD_PARTS_INVALID", "分片数量不匹配");
            }
            if (
                parts.some(
                    (part) => part.partNumber < 1 || part.partNumber > session.partCount,
                )
            ) {
                throw ApiError.badRequest("UPLOAD_PARTS_INVALID", "分片编号超出范围");
            }
        }

        await tx
            .update(uploadSessions)
            .set({ state: "completing", updatedAt: new Date() })
            .where(eq(uploadSessions.id, session.id));

        return session;
    });

    // Phase 2: Perform S3 multipart completion outside the DB transaction.
    if (claimed.multipartUploadId) {
        try {
            await completeMultipartUpload({
                bucket: claimed.stagingBucket,
                key: claimed.stagingKey,
                uploadId: claimed.multipartUploadId,
                parts: input.body.parts ?? [],
            });
        } catch (error) {
            await db
                .update(uploadSessions)
                .set({ state: "uploading", updatedAt: new Date() })
                .where(
                    and(
                        eq(uploadSessions.id, claimed.id),
                        eq(uploadSessions.state, "completing"),
                    ),
                )
                .catch(() => undefined);
            throw error;
        }
    }

    // Phase 3: Finalize session and enqueue verification job in a short transaction.
    return db.transaction(async (tx) => {
        const [session] = await tx
            .select()
            .from(uploadSessions)
            .where(
                and(
                    eq(uploadSessions.id, claimed.id),
                    eq(uploadSessions.state, "completing"),
                ),
            )
            .for("update")
            .limit(1);
        if (!session) {
            throw ApiError.conflict("UPLOAD_SESSION_NOT_ACTIVE", "上传会话状态已变更");
        }

        const now = new Date();
        if (session.artifactId) {
            await tx
                .update(artifacts)
                .set({
                    state: "verifying",
                    stagingKey: session.stagingKey,
                    errorCode: null,
                    updatedAt: now,
                })
                .where(eq(artifacts.id, session.artifactId));
            const job = await createJob(tx, {
                organizationId: input.organizationId,
                projectId: input.projectId,
                kind: "verify_artifact",
                payload: { artifactId: session.artifactId },
                createdBy: input.userId,
            });
            await tx
                .update(uploadSessions)
                .set({ state: "completed", completedAt: now, updatedAt: now })
                .where(eq(uploadSessions.id, session.id));
            return { session: toSessionDto({ ...session, state: "completed" }), job };
        }

        if (session.patchId) {
            await tx
                .update(deltaPatches)
                .set({
                    state: "verifying",
                    stagingKey: session.stagingKey,
                    errorCode: null,
                    updatedAt: now,
                })
                .where(eq(deltaPatches.id, session.patchId));
            const job = await createJob(tx, {
                organizationId: input.organizationId,
                projectId: input.projectId,
                kind: "verify_delta",
                payload: { patchId: session.patchId },
                createdBy: input.userId,
            });
            await tx
                .update(uploadSessions)
                .set({ state: "completed", completedAt: now, updatedAt: now })
                .where(eq(uploadSessions.id, session.id));
            return { session: toSessionDto({ ...session, state: "completed" }), job };
        }

        await tx
            .update(repoPackages)
            .set({
                state: "verifying",
                stagingKey: session.stagingKey,
                errorCode: null,
                updatedAt: now,
            })
            .where(eq(repoPackages.id, session.repoPackageId!));
        const job = await createJob(tx, {
            organizationId: input.organizationId,
            projectId: input.projectId,
            kind: "verify_repo_package",
            payload: { repoPackageId: session.repoPackageId },
            createdBy: input.userId,
        });
        await tx
            .update(uploadSessions)
            .set({ state: "completed", completedAt: now, updatedAt: now })
            .where(eq(uploadSessions.id, session.id));
        return { session: toSessionDto({ ...session, state: "completed" }), job };
    });
}

export async function abortUploadSession(input: {
    userId: string;
    organizationId: string;
    projectId: string;
    sessionId: string;
    requestId: string | null;
}) {
    const db = getDb();
    await requireProjectRole(input.userId, input.organizationId, input.projectId, "editor", db);
    const aborted = await db.transaction(async (tx) => {
        const [session] = await tx
            .select()
            .from(uploadSessions)
            .where(
                and(
                    eq(uploadSessions.organizationId, input.organizationId),
                    eq(uploadSessions.projectId, input.projectId),
                    eq(uploadSessions.id, input.sessionId),
                ),
            )
            .for("update")
            .limit(1);
        if (!session) {
            throw ApiError.notFound("UPLOAD_SESSION_NOT_FOUND", "上传会话不存在");
        }
        if (session.state === "completed" || session.state === "aborted") {
            return null;
        }
        await tx
            .update(uploadSessions)
            .set({ state: "aborted", abortedAt: new Date(), updatedAt: new Date() })
            .where(eq(uploadSessions.id, session.id));
        await recordAudit(tx, {
            organizationId: input.organizationId,
            actorUserId: input.userId,
            action: "upload.session_aborted",
            targetType: "upload_session",
            targetId: session.id,
            metadata: { projectId: input.projectId, fileName: session.fileName },
            requestId: input.requestId,
        });
        return session;
    });

    if (aborted) {
        if (aborted.multipartUploadId) {
            await abortMultipartUpload({
                bucket: aborted.stagingBucket,
                key: aborted.stagingKey,
                uploadId: aborted.multipartUploadId,
            }).catch(() => undefined);
        }
        await deleteObject({
            bucket: aborted.stagingBucket,
            key: aborted.stagingKey,
        }).catch(() => undefined);
    }
}

export async function cleanupExpiredSessions(limit = 25): Promise<number> {
    const db = getDb();
    const rows = await db
        .select({ id: uploadSessions.id })
        .from(uploadSessions)
        .where(
            and(
                sql`${uploadSessions.state}
                IN ('created', 'uploading', 'completing')`,
                sql`${uploadSessions.expiresAt}
                < now()`,
            ),
        )
        .limit(limit);
    let cleaned = 0;
    for (const candidate of rows) {
        const [expired] = await db
            .update(uploadSessions)
            .set({ state: "expired", updatedAt: new Date() })
            .where(
                and(
                    eq(uploadSessions.id, candidate.id),
                    sql`${uploadSessions.state}
                    IN ('created', 'uploading', 'completing')`,
                    sql`${uploadSessions.expiresAt}
                    < now()`,
                ),
            )
            .returning();
        if (!expired) {
            continue;
        }
        if (expired.multipartUploadId) {
            await abortMultipartUpload({
                bucket: expired.stagingBucket,
                key: expired.stagingKey,
                uploadId: expired.multipartUploadId,
            }).catch(() => undefined);
        }
        await deleteObject({
            bucket: expired.stagingBucket,
            key: expired.stagingKey,
        }).catch(() => undefined);
        cleaned += 1;
    }
    return cleaned;
}

export async function cleanupOrphanStagingObjects(
    maxAgeHours = 48,
    limit = 100,
): Promise<number> {
    if (!isStorageConfigured()) {
        return 0;
    }
    const stagingBucket = getStagingBucket();
    const objects = await listObjects({
        bucket: stagingBucket,
        prefix: "_staging/",
        maxKeys: limit,
    });
    if (objects.length === 0) {
        return 0;
    }
    const cutoff = Date.now() - maxAgeHours * 60 * 60 * 1000;
    const oldObjects = objects.filter(
        (obj) => obj.lastModified && obj.lastModified.getTime() < cutoff,
    );
    if (oldObjects.length === 0) {
        return 0;
    }
    const db = getDb();
    const keys = oldObjects.map((obj) => obj.key);
    const activeRows = await db
        .select({ stagingKey: sql<string | null>`${uploadSessions.stagingKey}` })
        .from(uploadSessions)
        .where(and(
            inArray(uploadSessions.stagingKey, keys),
            inArray(uploadSessions.state, ["created", "uploading", "completing"]),
        ))
        .unionAll(db.select({ stagingKey: artifacts.stagingKey }).from(artifacts)
            .where(and(eq(artifacts.state, "verifying"), inArray(artifacts.stagingKey, keys))))
        .unionAll(db.select({ stagingKey: deltaPatches.stagingKey }).from(deltaPatches)
            .where(and(
                eq(deltaPatches.state, "verifying"),
                inArray(deltaPatches.stagingKey, keys),
            )))
        .unionAll(db.select({ stagingKey: repoPackages.stagingKey }).from(repoPackages)
            .where(and(
                eq(repoPackages.state, "verifying"),
                inArray(repoPackages.stagingKey, keys),
            )));
    const activeKeys = new Set(activeRows.map((row) => row.stagingKey));
    let removed = 0;
    for (const obj of oldObjects) {
        if (activeKeys.has(obj.key)) {
            continue;
        }
        try {
            await deleteObject({ bucket: stagingBucket, key: obj.key });
            removed += 1;
        } catch (error) {
            getLogger().warn({ err: error }, "failed to delete orphan staging object");
        }
    }
    return removed;
}

export async function markSessionUploading(sessionId: string): Promise<void> {
    await getDb()
        .update(uploadSessions)
        .set({ state: "uploading", updatedAt: new Date() })
        .where(and(eq(uploadSessions.id, sessionId), eq(uploadSessions.state, "created")));
}
