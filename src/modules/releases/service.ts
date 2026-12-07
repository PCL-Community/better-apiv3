import { getDb } from "@/infrastructure/db";
import { isUniqueViolation } from "@/infrastructure/db/errors";
import {
    artifacts,
    deltaPatches,
    objectMirrorStates,
    projects,
    projectTargets,
    releases,
    storageMirrors,
} from "@/infrastructure/db/schema";
import { ApiError } from "@/infrastructure/http/errors";
import { validateArtifactFormat } from "@/infrastructure/storage/formats";
import { safeFileName } from "@/infrastructure/storage/keys";
import { recordAudit } from "@/modules/audit/service";
import { createJob } from "@/modules/jobs/service";
import { requireProjectRole } from "@/modules/projects/service";
import { and, desc, eq, inArray, sql } from "drizzle-orm";

import type {
    CreateArtifactInput,
    CreatePatchInput,
    CreateReleaseInput,
    ReleaseDetailDto,
    ReleaseDto,
    UpdateReleaseInput,
} from "./schemas";

type TargetRow = typeof projectTargets.$inferSelect;
type ArtifactRow = typeof artifacts.$inferSelect;
type PatchRow = typeof deltaPatches.$inferSelect;

function toTargetDto(target: TargetRow) {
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

export function toArtifactDto(artifact: ArtifactRow, target: TargetRow) {
    return {
        id: artifact.id,
        releaseId: artifact.releaseId,
        targetId: artifact.targetId,
        target: toTargetDto(target),
        fileName: artifact.fileName,
        size: artifact.declaredSize,
        sha256: artifact.declaredSha256,
        verifiedSha256: artifact.verifiedSha256,
        format: artifact.format,
        state: artifact.state,
        errorCode: artifact.errorCode,
        verifiedAt: artifact.verifiedAt?.toISOString() ?? null,
        createdAt: artifact.createdAt.toISOString(),
        updatedAt: artifact.updatedAt.toISOString(),
    };
}

export function toPatchDto(patch: PatchRow) {
    return {
        id: patch.id,
        baseArtifactId: patch.baseArtifactId,
        targetArtifactId: patch.targetArtifactId,
        fileName: patch.fileName,
        size: patch.size,
        sha256: patch.declaredSha256,
        verifiedSha256: patch.verifiedSha256,
        state: patch.state,
        errorCode: patch.errorCode,
        verifiedAt: patch.verifiedAt?.toISOString() ?? null,
        createdAt: patch.createdAt.toISOString(),
        updatedAt: patch.updatedAt.toISOString(),
    };
}

export async function listProjectReleases(
    userId: string,
    organizationId: string,
    projectId: string,
): Promise<ReleaseDto[]> {
    await requireProjectRole(userId, organizationId, projectId, "viewer");
    const db = getDb();
    const rows = await db
        .select()
        .from(releases)
        .where(eq(releases.projectId, projectId))
        .orderBy(desc(releases.createdAt), desc(releases.id));
    if (rows.length === 0) {
        return [];
    }
    const counts = await db
        .select({
            releaseId: artifacts.releaseId,
            total: sql<number>`count(*)::int`,
            verified: sql<number>`count(*) filter (where
            ${artifacts.state}
            =
            'verified'
            )
            :
            :
            int`,
        })
        .from(artifacts)
        .where(inArray(artifacts.releaseId, rows.map((row) => row.id)))
        .groupBy(artifacts.releaseId);
    const countMap = new Map(counts.map((count) => [count.releaseId, count]));
    return rows.map((row) => (
        {
            id: row.id,
            organizationId: row.organizationId,
            projectId: row.projectId,
            version: row.version,
            versionCode: row.versionCode,
            notes: row.notes,
            state: row.state,
            rowVersion: row.rowVersion,
            verifiedArtifactCount: countMap.get(row.id)?.verified ?? 0,
            artifactCount: countMap.get(row.id)?.total ?? 0,
            createdAt: row.createdAt.toISOString(),
            updatedAt: row.updatedAt.toISOString(),
        }
    ));
}

export async function getProjectRelease(
    userId: string,
    organizationId: string,
    projectId: string,
    releaseId: string,
): Promise<ReleaseDetailDto> {
    await requireProjectRole(userId, organizationId, projectId, "viewer");
    const db = getDb();
    const [release] = await db
        .select()
        .from(releases)
        .where(and(eq(releases.projectId, projectId), eq(releases.id, releaseId)))
        .limit(1);
    if (!release) {
        throw ApiError.notFound("RELEASE_NOT_FOUND", "版本不存在");
    }
    const artifactRows = await db
        .select({ artifact: artifacts, target: projectTargets })
        .from(artifacts)
        .innerJoin(projectTargets, eq(artifacts.targetId, projectTargets.id))
        .where(eq(artifacts.releaseId, releaseId))
        .orderBy(projectTargets.platform, projectTargets.arch, projectTargets.packageFormat);
    const patchRows = await db
        .select()
        .from(deltaPatches)
        .where(eq(deltaPatches.projectId, projectId))
        .orderBy(desc(deltaPatches.createdAt));
    return {
        id: release.id,
        organizationId: release.organizationId,
        projectId: release.projectId,
        version: release.version,
        versionCode: release.versionCode,
        notes: release.notes,
        state: release.state,
        rowVersion: release.rowVersion,
        artifactCount: artifactRows.length,
        verifiedArtifactCount: artifactRows.filter(
            (row) => row.artifact.state === "verified",
        ).length,
        artifacts: artifactRows.map((row) => toArtifactDto(row.artifact, row.target)),
        patches: patchRows
            .filter(
                (patch) =>
                    patch.baseArtifactId !== null &&
                    artifactRows.some((row) => row.artifact.id === patch.targetArtifactId),
            )
            .map(toPatchDto),
        createdAt: release.createdAt.toISOString(),
        updatedAt: release.updatedAt.toISOString(),
    };
}

export async function createProjectRelease(
    userId: string,
    organizationId: string,
    projectId: string,
    input: CreateReleaseInput,
    requestId: string | null,
): Promise<ReleaseDto> {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "editor", db);
    try {
        const created = await db.transaction(async (tx) => {
            const [release] = await tx
                .insert(releases)
                .values({
                    organizationId,
                    projectId,
                    version: input.version,
                    versionCode: input.versionCode,
                    notes: input.notes ?? "",
                    createdBy: userId,
                })
                .returning();
            if (!release) {
                throw new Error("Failed to create release");
            }
            await recordAudit(tx, {
                organizationId,
                actorUserId: userId,
                action: "release.created",
                targetType: "release",
                targetId: release.id,
                metadata: { projectId, version: release.version, versionCode: release.versionCode },
                requestId,
            });
            return release;
        });
        return {
            id: created.id,
            organizationId: created.organizationId,
            projectId: created.projectId,
            version: created.version,
            versionCode: created.versionCode,
            notes: created.notes,
            state: created.state,
            rowVersion: created.rowVersion,
            artifactCount: 0,
            verifiedArtifactCount: 0,
            createdAt: created.createdAt.toISOString(),
            updatedAt: created.updatedAt.toISOString(),
        };
    } catch (error) {
        if (isUniqueViolation(error)) {
            throw ApiError.conflict("RELEASE_EXISTS", "版本号或 version code 已存在");
        }
        throw error;
    }
}

export async function updateProjectRelease(
    userId: string,
    organizationId: string,
    projectId: string,
    releaseId: string,
    input: UpdateReleaseInput,
    requestId: string | null,
): Promise<ReleaseDto> {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "editor", db);
    const [current] = await db
        .select()
        .from(releases)
        .where(and(eq(releases.projectId, projectId), eq(releases.id, releaseId)))
        .limit(1);
    if (!current) {
        throw ApiError.notFound("RELEASE_NOT_FOUND", "版本不存在");
    }
    if (current.state !== "draft") {
        throw ApiError.conflict("RELEASE_NOT_EDITABLE", "只有草稿版本可以修改");
    }
    if (current.rowVersion !== input.rowVersion) {
        throw ApiError.conflict("ROW_VERSION_CONFLICT", "版本已被其他人修改，请刷新后重试");
    }
    const [updated] = await db
        .update(releases)
        .set({
            ...(
                input.version !== undefined
                    ? { version: input.version }
                    : {}
            ),
            ...(
                input.versionCode !== undefined
                    ? { versionCode: input.versionCode }
                    : {}
            ),
            ...(
                input.notes !== undefined
                    ? { notes: input.notes }
                    : {}
            ),
            rowVersion: current.rowVersion + 1,
            updatedAt: new Date(),
        })
        .where(and(eq(releases.id, releaseId), eq(releases.rowVersion, input.rowVersion)))
        .returning();
    if (!updated) {
        throw ApiError.conflict("ROW_VERSION_CONFLICT", "版本已被其他人修改，请刷新后重试");
    }
    await recordAudit(db, {
        organizationId,
        actorUserId: userId,
        action: "release.updated",
        targetType: "release",
        targetId: releaseId,
        metadata: { projectId, fields: Object.keys(input) },
        requestId,
    });
    return {
        id: updated.id,
        organizationId: updated.organizationId,
        projectId: updated.projectId,
        version: updated.version,
        versionCode: updated.versionCode,
        notes: updated.notes,
        state: updated.state,
        rowVersion: updated.rowVersion,
        artifactCount: 0,
        verifiedArtifactCount: 0,
        createdAt: updated.createdAt.toISOString(),
        updatedAt: updated.updatedAt.toISOString(),
    };
}

export async function createProjectArtifact(
    userId: string,
    organizationId: string,
    projectId: string,
    releaseId: string,
    input: CreateArtifactInput,
    requestId: string | null,
) {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "editor", db);
    const [release] = await db
        .select()
        .from(releases)
        .where(and(eq(releases.projectId, projectId), eq(releases.id, releaseId)))
        .limit(1);
    if (!release) {
        throw ApiError.notFound("RELEASE_NOT_FOUND", "版本不存在");
    }
    if (release.state !== "draft") {
        throw ApiError.conflict("RELEASE_NOT_EDITABLE", "只有草稿版本可以添加产物");
    }
    const [target] = await db
        .select()
        .from(projectTargets)
        .where(
            and(
                eq(projectTargets.projectId, projectId),
                eq(projectTargets.id, input.targetId),
            ),
        )
        .limit(1);
    if (!target) {
        throw ApiError.notFound("TARGET_NOT_FOUND", "目标不存在");
    }
    if (target.delivery !== "direct") {
        throw ApiError.badRequest(
            "TARGET_DELIVERY_NOT_DIRECT",
            "包仓库目标不接受自更新产物",
        );
    }
    const formatError = validateArtifactFormat(target.packageFormat, input.format);
    if (formatError) {
        throw ApiError.badRequest("ARTIFACT_FORMAT_INVALID", formatError);
    }
    try {
        const created = await db.transaction(async (tx) => {
            const [artifact] = await tx
                .insert(artifacts)
                .values({
                    organizationId,
                    projectId,
                    releaseId,
                    targetId: input.targetId,
                    fileName: safeFileName(input.fileName),
                    declaredSha256: input.sha256,
                    declaredSize: input.size,
                    format: input.format,
                    createdBy: userId,
                })
                .returning();
            if (!artifact) {
                throw new Error("Failed to create artifact");
            }
            await recordAudit(tx, {
                organizationId,
                actorUserId: userId,
                action: "artifact.declared",
                targetType: "artifact",
                targetId: artifact.id,
                metadata: {
                    projectId,
                    releaseId,
                    targetId: input.targetId,
                    sha256: input.sha256,
                    size: input.size,
                },
                requestId,
            });
            return artifact;
        });
        return toArtifactDto(created, target);
    } catch (error) {
        if (isUniqueViolation(error)) {
            throw ApiError.conflict("ARTIFACT_EXISTS", "该版本和目标已经声明过产物");
        }
        throw error;
    }
}

export async function updateRejectedArtifact(
    userId: string,
    organizationId: string,
    projectId: string,
    releaseId: string,
    artifactId: string,
    input: CreateArtifactInput,
) {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "editor", db);
    const [release] = await db
        .select({ state: releases.state })
        .from(releases)
        .where(and(eq(releases.projectId, projectId), eq(releases.id, releaseId)))
        .limit(1);
    if (!release) {
        throw ApiError.notFound("RELEASE_NOT_FOUND", "版本不存在");
    }
    if (release.state !== "draft") {
        throw ApiError.conflict("RELEASE_NOT_EDITABLE", "只有草稿版本可以修改产物");
    }
    const [current] = await db
        .select()
        .from(artifacts)
        .where(
            and(
                eq(artifacts.projectId, projectId),
                eq(artifacts.releaseId, releaseId),
                eq(artifacts.id, artifactId),
            ),
        )
        .limit(1);
    if (!current) {
        throw ApiError.notFound("ARTIFACT_NOT_FOUND", "产物不存在");
    }
    if (current.state !== "pending_upload" && current.state !== "rejected") {
        throw ApiError.conflict("ARTIFACT_NOT_EDITABLE", "已验证的产物不能重新声明");
    }
    const [target] = await db
        .select()
        .from(projectTargets)
        .where(eq(projectTargets.id, current.targetId))
        .limit(1);
    if (!target) {
        throw ApiError.notFound("TARGET_NOT_FOUND", "目标不存在");
    }
    const formatError = validateArtifactFormat(target.packageFormat, input.format);
    if (formatError) {
        throw ApiError.badRequest("ARTIFACT_FORMAT_INVALID", formatError);
    }
    const [updated] = await db
        .update(artifacts)
        .set({
            fileName: safeFileName(input.fileName),
            declaredSha256: input.sha256,
            declaredSize: input.size,
            format: input.format,
            state: "pending_upload",
            errorCode: null,
            updatedAt: new Date(),
        })
        .where(
            and(
                eq(artifacts.id, artifactId),
                eq(artifacts.projectId, projectId),
                eq(artifacts.releaseId, releaseId),
                sql`${artifacts.state}
                IN ('pending_upload', 'rejected')`,
            ),
        )
        .returning();
    if (!updated) {
        throw ApiError.conflict("ARTIFACT_NOT_EDITABLE", "产物状态已变化，无法重新声明");
    }
    return toArtifactDto(updated, target);
}

export type VerifiedArtifactCandidate = {
    id: string;
    releaseId: string;
    releaseVersion: string;
    fileName: string;
    sha256: string;
    size: number;
    targetId: string;
    target: {
        id: string;
        platform: TargetRow["platform"];
        arch: TargetRow["arch"];
        packageFormat: string;
        delivery: TargetRow["delivery"];
    };
};

export async function listVerifiedArtifacts(
    userId: string,
    organizationId: string,
    projectId: string,
): Promise<VerifiedArtifactCandidate[]> {
    await requireProjectRole(userId, organizationId, projectId, "viewer");
    const rows = await getDb()
        .select({ artifact: artifacts, release: releases, target: projectTargets })
        .from(artifacts)
        .innerJoin(releases, eq(artifacts.releaseId, releases.id))
        .innerJoin(projectTargets, eq(artifacts.targetId, projectTargets.id))
        .where(
            and(
                eq(artifacts.projectId, projectId),
                eq(artifacts.state, "verified"),
            ),
        )
        .orderBy(desc(artifacts.createdAt));
    return rows.flatMap(({ artifact, release, target }) => {
        if (!artifact.verifiedSha256 || !artifact.verifiedSize) {
            return [];
        }
        return [
            {
                id: artifact.id,
                releaseId: release.id,
                releaseVersion: release.version,
                fileName: artifact.fileName,
                sha256: artifact.verifiedSha256,
                size: artifact.verifiedSize,
                targetId: target.id,
                target: {
                    id: target.id,
                    platform: target.platform,
                    arch: target.arch,
                    packageFormat: target.packageFormat,
                    delivery: target.delivery,
                },
            },
        ];
    });
}

export async function resyncArtifactMirror(
    userId: string,
    organizationId: string,
    projectId: string,
    releaseId: string,
    artifactId: string,
    mirrorId: string,
    requestId: string | null,
) {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "editor", db);
    const [artifact] = await db
        .select()
        .from(artifacts)
        .where(
            and(
                eq(artifacts.projectId, projectId),
                eq(artifacts.releaseId, releaseId),
                eq(artifacts.id, artifactId),
            ),
        )
        .limit(1);
    if (!artifact) {
        throw ApiError.notFound("ARTIFACT_NOT_FOUND", "产物不存在");
    }
    if (
        artifact.state !== "verified" ||
        !artifact.objectKey ||
        !artifact.verifiedSize ||
        !artifact.verifiedSha256
    ) {
        throw ApiError.conflict("ARTIFACT_NOT_VERIFIED", "产物尚未验证，不能同步镜像");
    }
    const [mirror] = await db
        .select()
        .from(storageMirrors)
        .where(
            and(
                eq(storageMirrors.projectId, projectId),
                eq(storageMirrors.id, mirrorId),
                eq(storageMirrors.enabled, true),
            ),
        )
        .limit(1);
    if (!mirror) {
        throw ApiError.notFound("MIRROR_NOT_FOUND", "镜像不存在或未启用");
    }
    return db.transaction(async (tx) => {
        await tx
            .insert(objectMirrorStates)
            .values({
                objectKey: artifact.objectKey!,
                mirrorId: mirror.id,
                organizationId,
                projectId,
                objectSize: artifact.verifiedSize!,
                objectSha256: artifact.verifiedSha256!,
                state: "pending",
            })
            .onConflictDoUpdate({
                target: [objectMirrorStates.objectKey, objectMirrorStates.mirrorId],
                set: {
                    state: "pending",
                    errorCode: null,
                    nextRetryAt: null,
                    updatedAt: new Date(),
                },
            });
        const job = await createJob(tx, {
            organizationId,
            projectId,
            kind: "mirror_object",
            payload: {
                objectKey: artifact.objectKey,
                mirrorId: mirror.id,
                objectSize: artifact.verifiedSize,
                objectSha256: artifact.verifiedSha256,
            },
            createdBy: userId,
        });
        await recordAudit(tx, {
            organizationId,
            actorUserId: userId,
            action: "storage_mirror.resync_requested",
            targetType: "storage_mirror",
            targetId: mirror.id,
            metadata: { projectId, releaseId, artifactId, objectKey: artifact.objectKey },
            requestId,
        });
        return job;
    });
}

export async function createProjectPatch(
    userId: string,
    organizationId: string,
    projectId: string,
    releaseId: string,
    input: CreatePatchInput,
    requestId: string | null,
) {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "editor", db);
    const rows = await db
        .select({ artifact: artifacts, target: projectTargets })
        .from(artifacts)
        .innerJoin(projectTargets, eq(artifacts.targetId, projectTargets.id))
        .where(eq(artifacts.projectId, projectId));
    const base = rows.find((row) => row.artifact.id === input.baseArtifactId);
    const target = rows.find((row) => row.artifact.id === input.targetArtifactId);
    if (!base || !target) {
        throw ApiError.notFound("ARTIFACT_NOT_FOUND", "基线或目标产物不存在");
    }
    if (base.artifact.id === target.artifact.id) {
        throw ApiError.badRequest("PATCH_SAME_ARTIFACT", "基线和目标不能是同一个产物");
    }
    if (base.artifact.state !== "verified" || target.artifact.state !== "verified") {
        throw ApiError.conflict("ARTIFACT_NOT_VERIFIED", "基线或目标产物尚未验证");
    }
    if (base.target.id !== target.target.id) {
        throw ApiError.badRequest("PATCH_TARGET_MISMATCH", "基线和目标必须属于同一目标");
    }
    if (!target.target.patchSupported) {
        throw ApiError.badRequest("PATCH_NOT_SUPPORTED", "该目标不支持增量补丁");
    }
    const expectedName = `${base.artifact.verifiedSha256}_${target.artifact.verifiedSha256}.patch`;
    if (input.fileName !== expectedName) {
        throw ApiError.badRequest(
            "PATCH_FILE_NAME_INVALID",
            `补丁文件名必须是 ${expectedName}`,
        );
    }
    if (target.artifact.releaseId !== releaseId) {
        throw ApiError.badRequest("PATCH_TARGET_MISMATCH", "目标产物必须属于当前版本");
    }
    try {
        const created = await db.transaction(async (tx) => {
            const [patch] = await tx
                .insert(deltaPatches)
                .values({
                    organizationId,
                    projectId,
                    baseArtifactId: base.artifact.id,
                    targetArtifactId: target.artifact.id,
                    fileName: input.fileName,
                    declaredSha256: input.sha256,
                    size: input.size,
                    createdBy: userId,
                })
                .returning();
            if (!patch) {
                throw new Error("Failed to create patch");
            }
            await recordAudit(tx, {
                organizationId,
                actorUserId: userId,
                action: "delta_patch.declared",
                targetType: "delta_patch",
                targetId: patch.id,
                metadata: { projectId, releaseId, ...input },
                requestId,
            });
            return patch;
        });
        return toPatchDto(created);
    } catch (error) {
        if (isUniqueViolation(error)) {
            throw ApiError.conflict("PATCH_EXISTS", "该基线和目标已经存在补丁");
        }
        throw error;
    }
}

export async function getArtifactMirrorStates(
    userId: string,
    organizationId: string,
    projectId: string,
    releaseId: string,
    artifactId: string,
) {
    await requireProjectRole(userId, organizationId, projectId, "viewer");
    const [artifact] = await getDb()
        .select()
        .from(artifacts)
        .where(
            and(
                eq(artifacts.projectId, projectId),
                eq(artifacts.releaseId, releaseId),
                eq(artifacts.id, artifactId),
            ),
        )
        .limit(1);
    if (!artifact) {
        throw ApiError.notFound("ARTIFACT_NOT_FOUND", "产物不存在");
    }
    if (!artifact.objectKey) {
        return [];
    }
    const rows = await getDb()
        .select({ state: objectMirrorStates, mirror: storageMirrors })
        .from(objectMirrorStates)
        .innerJoin(storageMirrors, eq(objectMirrorStates.mirrorId, storageMirrors.id))
        .where(
            and(
                eq(objectMirrorStates.projectId, projectId),
                eq(objectMirrorStates.objectKey, artifact.objectKey),
            ),
        )
        .orderBy(storageMirrors.priority, storageMirrors.createdAt);
    return rows.map((row) => (
        {
            mirrorId: row.mirror.id,
            name: row.mirror.name,
            kind: row.mirror.kind,
            required: row.mirror.required,
            state: row.state.state,
            verifiedAt: row.state.verifiedAt?.toISOString() ?? null,
            errorCode: row.state.errorCode,
        }
    ));
}

export async function getArtifactForUpload(
    organizationId: string,
    projectId: string,
    artifactId: string,
) {
    const [row] = await getDb()
        .select({ artifact: artifacts, target: projectTargets })
        .from(artifacts)
        .innerJoin(projectTargets, eq(artifacts.targetId, projectTargets.id))
        .where(
            and(
                eq(artifacts.organizationId, organizationId),
                eq(artifacts.projectId, projectId),
                eq(artifacts.id, artifactId),
            ),
        )
        .limit(1);
    return row ?? null;
}

export async function getPatchForUpload(
    organizationId: string,
    projectId: string,
    patchId: string,
) {
    const [row] = await getDb()
        .select()
        .from(deltaPatches)
        .where(
            and(
                eq(deltaPatches.organizationId, organizationId),
                eq(deltaPatches.projectId, projectId),
                eq(deltaPatches.id, patchId),
            ),
        )
        .limit(1);
    return row ?? null;
}

export async function assertReleaseProject(
    organizationId: string,
    projectId: string,
    releaseId: string,
): Promise<void> {
    const [row] = await getDb()
        .select({ id: releases.id })
        .from(releases)
        .where(
            and(
                eq(releases.organizationId, organizationId),
                eq(releases.projectId, projectId),
                eq(releases.id, releaseId),
            ),
        )
        .limit(1);
    if (!row) {
        throw ApiError.notFound("RELEASE_NOT_FOUND", "版本不存在");
    }
}

export async function listProjectArtifacts(projectId: string) {
    return getDb()
        .select({ artifact: artifacts, target: projectTargets, project: projects })
        .from(artifacts)
        .innerJoin(projectTargets, eq(artifacts.targetId, projectTargets.id))
        .innerJoin(projects, eq(artifacts.projectId, projects.id))
        .where(eq(artifacts.projectId, projectId));
}
