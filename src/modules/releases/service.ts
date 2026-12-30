import { getDb } from "@/infrastructure/db";
import {
    artifacts,
    jobs,
    objectMirrorStates,
    projects,
    projectTargets,
    releases,
    storageMirrors,
} from "@/infrastructure/db/schema";
import { ApiError } from "@/infrastructure/http/errors";
import { requireLockedOrganizationRole } from "@/modules/access/service";
import { recordAudit } from "@/modules/audit/service";
import { createJob, lockJobQueue } from "@/modules/jobs/service";
import { requireProjectRole } from "@/modules/projects/service";
import { and, desc, eq, inArray, sql } from "drizzle-orm";

import type { ReleaseDetailDto, ReleaseDto } from "./schemas";

type TargetRow = typeof projectTargets.$inferSelect;
type ArtifactRow = typeof artifacts.$inferSelect;

function toTargetDto(target: TargetRow) {
    return {
        id: target.id,
        organizationId: target.organizationId,
        projectId: target.projectId,
        platform: target.platform,
        arch: target.arch,
        packageFormat: target.packageFormat,
        delivery: target.delivery,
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
        size: artifact.size,
        sha256: artifact.sha256,
        format: artifact.format,
        verifiedAt: artifact.verifiedAt.toISOString(),
        createdAt: artifact.createdAt.toISOString(),
        updatedAt: artifact.updatedAt.toISOString(),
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
        })
        .from(artifacts)
        .where(
            inArray(
                artifacts.releaseId,
                rows.map((row) => row.id),
            ),
        )
        .groupBy(artifacts.releaseId);
    const countMap = new Map(counts.map((count) => [count.releaseId, count]));
    return rows.map((row) => ({
        id: row.id,
        organizationId: row.organizationId,
        projectId: row.projectId,
        version: row.version,
        versionCode: row.versionCode,
        notes: row.notes,
        state: row.state,
        rowVersion: row.rowVersion,
        artifactCount: countMap.get(row.id)?.total ?? 0,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
    }));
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
        artifacts: artifactRows.map((row) => toArtifactDto(row.artifact, row.target)),
        createdAt: release.createdAt.toISOString(),
        updatedAt: release.updatedAt.toISOString(),
    };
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
        .where(eq(artifacts.projectId, projectId))
        .orderBy(desc(artifacts.createdAt));
    return rows.map(({ artifact, release, target }) => ({
        id: artifact.id,
        releaseId: release.id,
        releaseVersion: release.version,
        fileName: artifact.fileName,
        sha256: artifact.sha256,
        size: artifact.size,
        targetId: target.id,
        target: {
            id: target.id,
            platform: target.platform,
            arch: target.arch,
            packageFormat: target.packageFormat,
            delivery: target.delivery,
        },
    }));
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
        await requireLockedOrganizationRole(tx, userId, organizationId, "editor");
        await lockJobQueue(tx, projectId);
        const [scheduled] = await tx
            .insert(objectMirrorStates)
            .values({
                objectKey: artifact.objectKey,
                mirrorId: mirror.id,
                organizationId,
                projectId,
                objectSize: artifact.size,
                objectSha256: artifact.sha256,
                state: "pending",
            })
            .onConflictDoUpdate({
                target: [objectMirrorStates.objectKey, objectMirrorStates.mirrorId],
                setWhere: sql`not exists(select 1 from ${jobs} active where active.id = ${objectMirrorStates.jobId}
                    and active.state in ('queued', 'running'))`,
                set: {
                    state: "pending",
                    errorCode: null,
                    nextRetryAt: null,
                    updatedAt: new Date(),
                },
            })
            .returning({ key: objectMirrorStates.objectKey });
        if (!scheduled) {
            const [active] = await tx
                .select({ job: jobs })
                .from(objectMirrorStates)
                .innerJoin(jobs, eq(jobs.id, objectMirrorStates.jobId))
                .where(
                    and(
                        eq(jobs.projectId, projectId),
                        eq(objectMirrorStates.objectKey, artifact.objectKey),
                        eq(objectMirrorStates.mirrorId, mirrorId),
                    ),
                );
            if (!active) {
                throw ApiError.conflict("MIRROR_SYNC_CHANGED", "镜像状态已更新，请重试");
            }
            return active.job;
        }
        const job = await createJob(tx, {
            organizationId,
            projectId,
            kind: "mirror_object",
            payload: {
                objectKey: artifact.objectKey,
                mirrorId: mirror.id,
                objectSize: artifact.size,
                objectSha256: artifact.sha256,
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
    return rows.map((row) => ({
        mirrorId: row.mirror.id,
        name: row.mirror.name,
        kind: row.mirror.kind,
        required: row.mirror.required,
        state: row.state.state,
        verifiedAt: row.state.verifiedAt?.toISOString() ?? null,
        errorCode: row.state.errorCode,
    }));
}

export async function listProjectArtifacts(projectId: string) {
    return getDb()
        .select({ artifact: artifacts, target: projectTargets, project: projects })
        .from(artifacts)
        .innerJoin(projectTargets, eq(artifacts.targetId, projectTargets.id))
        .innerJoin(projects, eq(artifacts.projectId, projects.id))
        .where(eq(artifacts.projectId, projectId));
}
