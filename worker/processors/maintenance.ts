import { getDb, getPoolStats } from "@/infrastructure/db";
import {
    channelManifestPointers,
    channelRepoMemberships,
    channelRepoPointers,
    channels,
    channelSparklePointers,
    jobs,
    manifestPublications,
    projects,
    projectTargets,
    repoPackages,
    repoPublicationFiles,
    repoPublications,
    sparklePublications,
} from "@/infrastructure/db/schema";
import { cleanupExpiredIdempotencyRecords } from "@/infrastructure/http/idempotency";
import { getLogger } from "@/infrastructure/http/logger";
import { getMetrics } from "@/infrastructure/metrics";
import { deleteObject, getStorageBucket, isStorageConfigured } from "@/infrastructure/storage/s3";
import { recordAuditSafe } from "@/modules/audit/service";
import { retryDueMirrorStates, sampleVerifyMirrorStates } from "@/modules/mirrors/sync";
import { cleanupExpiredSessions, cleanupOrphanStagingObjects } from "@/modules/uploads/service";
import { and, eq, inArray, isNotNull, isNull, lte, sql } from "drizzle-orm";

const SEVEN_DAYS_SECONDS = 7 * 24 * 60 * 60;
const TWENTY_FOUR_HOURS_SECONDS = 24 * 60 * 60;

export async function scanManifestExpiries(): Promise<{
    scanned: number;
    warningCount: number;
    criticalCount: number;
}> {
    const db = getDb();
    const rows = await db
        .select({
            projectSlug: projects.slug,
            channelSlug: channels.slug,
            platform: projectTargets.platform,
            arch: projectTargets.arch,
            packageFormat: projectTargets.packageFormat,
            publicationId: manifestPublications.id,
            expiresAt: manifestPublications.expiresAt,
        })
        .from(channelManifestPointers)
        .innerJoin(
            manifestPublications,
            eq(channelManifestPointers.publicationId, manifestPublications.id),
        )
        .innerJoin(channels, eq(channelManifestPointers.channelId, channels.id))
        .innerJoin(projects, eq(channels.projectId, projects.id))
        .innerJoin(projectTargets, eq(channelManifestPointers.targetId, projectTargets.id));

    const metrics = getMetrics();
    metrics.manifestSecondsUntilExpiry.clear();

    const logger = getLogger();
    const nowMs = Date.now();
    let warningCount = 0;
    let criticalCount = 0;

    for (const row of rows) {
        const secondsRemaining = Math.floor((
                                                row.expiresAt.getTime() - nowMs
                                            ) / 1000);
        const targetLabel = `${row.platform}-${row.arch}-${row.packageFormat}`;
        metrics.manifestSecondsUntilExpiry.set(secondsRemaining, {
            project: row.projectSlug,
            channel: row.channelSlug,
            target: targetLabel,
        });

        if (secondsRemaining < TWENTY_FOUR_HOURS_SECONDS) {
            criticalCount += 1;
            logger.error(
                {
                    event: "manifest.expiring_critical",
                    project: row.projectSlug,
                    channel: row.channelSlug,
                    target: targetLabel,
                    publicationId: row.publicationId,
                    expiresAt: row.expiresAt.toISOString(),
                    secondsRemaining,
                },
                "active channel manifest expires within 24 hours",
            );
        } else if (secondsRemaining < SEVEN_DAYS_SECONDS) {
            warningCount += 1;
            logger.warn(
                {
                    event: "manifest.expiring_warning",
                    project: row.projectSlug,
                    channel: row.channelSlug,
                    target: targetLabel,
                    publicationId: row.publicationId,
                    expiresAt: row.expiresAt.toISOString(),
                    secondsRemaining,
                },
                "active channel manifest expires within 7 days",
            );
        }
    }

    return { scanned: rows.length, warningCount, criticalCount };
}

export async function updateJobQueueMetrics(): Promise<void> {
    const db = getDb();
    const metrics = getMetrics();
    const result = await db
        .select({
            state: jobs.state,
            kind: jobs.kind,
            count: sql<number>`count(*)::int`,
        })
        .from(jobs)
        .where(sql`${jobs.state}
        IN ('queued', 'running')`)
        .groupBy(jobs.state, jobs.kind);

    metrics.jobsQueueDepth.clear();
    for (const row of result) {
        metrics.jobsQueueDepth.set(row.count, { state: row.state, kind: row.kind });
    }

    const pool = getPoolStats();
    metrics.dbPoolConnections.set(pool.total, { state: "total" });
    metrics.dbPoolConnections.set(pool.idle, { state: "idle" });
    metrics.dbPoolConnections.set(pool.waiting, { state: "waiting" });
}

export async function scanSparkleExpiries(): Promise<{
    scanned: number;
    warningCount: number;
    criticalCount: number;
}> {
    const db = getDb();
    const rows = await db
        .select({
            projectSlug: projects.slug,
            channelSlug: channels.slug,
            platform: projectTargets.platform,
            arch: projectTargets.arch,
            packageFormat: projectTargets.packageFormat,
            publicationId: sparklePublications.id,
            expiresAt: sparklePublications.expiresAt,
        })
        .from(channelSparklePointers)
        .innerJoin(
            sparklePublications,
            eq(channelSparklePointers.publicationId, sparklePublications.id),
        )
        .innerJoin(channels, eq(channelSparklePointers.channelId, channels.id))
        .innerJoin(projects, eq(channels.projectId, projects.id))
        .innerJoin(projectTargets, eq(channelSparklePointers.targetId, projectTargets.id));

    const metrics = getMetrics();
    metrics.sparkleSecondsUntilExpiry.clear();

    const logger = getLogger();
    const nowMs = Date.now();
    let warningCount = 0;
    let criticalCount = 0;

    for (const row of rows) {
        const secondsRemaining = Math.floor((
                                                row.expiresAt.getTime() - nowMs
                                            ) / 1000);
        const targetLabel = `${row.platform}-${row.arch}-${row.packageFormat}`;
        metrics.sparkleSecondsUntilExpiry.set(secondsRemaining, {
            project: row.projectSlug,
            channel: row.channelSlug,
            target: targetLabel,
        });

        if (secondsRemaining < TWENTY_FOUR_HOURS_SECONDS) {
            criticalCount += 1;
            logger.error(
                {
                    event: "sparkle.expiring_critical",
                    project: row.projectSlug,
                    channel: row.channelSlug,
                    target: targetLabel,
                    publicationId: row.publicationId,
                    expiresAt: row.expiresAt.toISOString(),
                    secondsRemaining,
                },
                "active channel Sparkle appcast expires within 24 hours",
            );
        } else if (secondsRemaining < SEVEN_DAYS_SECONDS) {
            warningCount += 1;
            logger.warn(
                {
                    event: "sparkle.expiring_warning",
                    project: row.projectSlug,
                    channel: row.channelSlug,
                    target: targetLabel,
                    publicationId: row.publicationId,
                    expiresAt: row.expiresAt.toISOString(),
                    secondsRemaining,
                },
                "active channel Sparkle appcast expires within 7 days",
            );
        }
    }

    return { scanned: rows.length, warningCount, criticalCount };
}

export async function scanRepoExpiries(): Promise<{
    scanned: number;
    warningCount: number;
    criticalCount: number;
}> {
    const db = getDb();
    const rows = await db
        .select({
            projectSlug: projects.slug,
            channelSlug: channels.slug,
            format: channelRepoPointers.format,
            repoArchKey: channelRepoPointers.repoArchKey,
            publicationId: repoPublications.id,
            validUntil: repoPublications.validUntil,
        })
        .from(channelRepoPointers)
        .innerJoin(repoPublications, eq(channelRepoPointers.publicationId, repoPublications.id))
        .innerJoin(channels, eq(channelRepoPointers.channelId, channels.id))
        .innerJoin(projects, eq(channels.projectId, projects.id));

    const metrics = getMetrics();
    metrics.repoSecondsUntilExpiry.clear();

    const logger = getLogger();
    const nowMs = Date.now();
    let warningCount = 0;
    let criticalCount = 0;

    for (const row of rows) {
        if (!row.validUntil) {
            continue;
        }
        const secondsRemaining = Math.floor((
                                                row.validUntil.getTime() - nowMs
                                            ) / 1000);
        metrics.repoSecondsUntilExpiry.set(secondsRemaining, {
            project: row.projectSlug,
            channel: row.channelSlug,
            format: row.format,
            arch: row.repoArchKey,
        });

        if (secondsRemaining < TWENTY_FOUR_HOURS_SECONDS) {
            criticalCount += 1;
            logger.error(
                {
                    event: "repo.expiring_critical",
                    project: row.projectSlug,
                    channel: row.channelSlug,
                    format: row.format,
                    arch: row.repoArchKey,
                    publicationId: row.publicationId,
                    validUntil: row.validUntil.toISOString(),
                    secondsRemaining,
                },
                "active repository snapshot expires within 24 hours",
            );
        } else if (secondsRemaining < SEVEN_DAYS_SECONDS) {
            warningCount += 1;
            logger.warn(
                {
                    event: "repo.expiring_warning",
                    project: row.projectSlug,
                    channel: row.channelSlug,
                    format: row.format,
                    arch: row.repoArchKey,
                    publicationId: row.publicationId,
                    validUntil: row.validUntil.toISOString(),
                    secondsRemaining,
                },
                "active repository snapshot expires within 7 days",
            );
        }
    }

    return { scanned: rows.length, warningCount, criticalCount };
}

export async function cleanupRetiredRepoObjects(limit = 50): Promise<{
    packagesCleaned: number;
    snapshotsCleaned: number;
}> {
    if (!isStorageConfigured()) {
        return { packagesCleaned: 0, snapshotsCleaned: 0 };
    }
    const db = getDb();
    const now = new Date();
    const bucket = getStorageBucket();
    let packagesCleaned = 0;
    let snapshotsCleaned = 0;

    const expiredPackages = await db
        .select()
        .from(repoPackages)
        .where(
            and(
                eq(repoPackages.state, "retired"),
                isNotNull(repoPackages.objectKey),
                isNotNull(repoPackages.deleteAfterAt),
                lte(repoPackages.deleteAfterAt, now),
            ),
        )
        .limit(limit);

    for (const pkg of expiredPackages) {
        const activeMembership = await db
            .select({ id: channelRepoMemberships.id })
            .from(channelRepoMemberships)
            .where(
                and(
                    eq(channelRepoMemberships.repoPackageId, pkg.id),
                    isNull(channelRepoMemberships.removedAt),
                ),
            )
            .limit(1);
        if (activeMembership.length > 0) {
            continue;
        }
        if (pkg.objectKey) {
            try {
                await deleteObject({ bucket, key: pkg.objectKey });
            } catch (error) {
                getLogger().warn({ err: error, packageId: pkg.id }, "failed to prune retired package");
                continue;
            }
        }
        await db
            .update(repoPackages)
            .set({ objectKey: null, updatedAt: now })
            .where(eq(repoPackages.id, pkg.id));
        await recordAuditSafe(db, {
            organizationId: pkg.organizationId,
            actorUserId: null,
            action: "repo_package.pruned",
            targetType: "repo_package",
            targetId: pkg.id,
            metadata: { projectId: pkg.projectId, previousObjectKey: pkg.objectKey },
        });
        packagesCleaned += 1;
    }

    const expiredSnapshots = await db
        .select()
        .from(repoPublications)
        .where(
            and(
                inArray(repoPublications.state, ["superseded", "rejected"]),
                isNotNull(repoPublications.deleteAfterAt),
                lte(repoPublications.deleteAfterAt, now),
            ),
        )
        .limit(limit);

    for (const pub of expiredSnapshots) {
        const activePointer = await db
            .select({ publicationId: channelRepoPointers.publicationId })
            .from(channelRepoPointers)
            .where(eq(channelRepoPointers.publicationId, pub.id))
            .limit(1);
        if (activePointer.length > 0) {
            continue;
        }
        const files = await db
            .select({ objectKey: repoPublicationFiles.objectKey })
            .from(repoPublicationFiles)
            .where(eq(repoPublicationFiles.publicationId, pub.id));
        try {
            for (const file of files) {
                await deleteObject({ bucket, key: file.objectKey });
            }
        } catch (error) {
            getLogger().warn({ err: error, publicationId: pub.id }, "failed to prune repo snapshot");
            continue;
        }
        await db.delete(repoPublications).where(eq(repoPublications.id, pub.id));
        await recordAuditSafe(db, {
            organizationId: pub.organizationId,
            actorUserId: null,
            action: "repo_publication.pruned",
            targetType: "repo_publication",
            targetId: pub.id,
            metadata: {
                projectId: pub.projectId,
                channelId: pub.channelId,
                format: pub.format,
                repoArch: pub.repoArch,
                fileCount: files.length,
            },
        });
        snapshotsCleaned += 1;
    }

    return { packagesCleaned, snapshotsCleaned };
}

export async function runMaintenanceTick(): Promise<void> {
    const logger = getLogger();

    await cleanupExpiredSessions().catch((error) => {
        logger.warn({ err: error }, "failed to clean expired upload sessions");
    });

    await cleanupExpiredIdempotencyRecords().catch((error) => {
        logger.warn({ err: error }, "failed to clean expired idempotency records");
    });

    const retried = await retryDueMirrorStates().catch((error) => {
        logger.warn({ err: error }, "failed to retry due mirror states");
        return 0;
    });
    if (retried > 0) {
        logger.info({ retried }, "re-enqueued failed mirror sync jobs");
    }

    await scanManifestExpiries().catch((error) => {
        logger.warn({ err: error }, "failed to scan manifest expiries");
    });

    await scanSparkleExpiries().catch((error) => {
        logger.warn({ err: error }, "failed to scan sparkle expiries");
    });

    await scanRepoExpiries().catch((error) => {
        logger.warn({ err: error }, "failed to scan repo expiries");
    });

    await updateJobQueueMetrics().catch((error) => {
        logger.warn({ err: error }, "failed to update job queue metrics");
    });
}

export async function runHourlyMaintenanceTick(): Promise<void> {
    const logger = getLogger();

    const orphanCount = await cleanupOrphanStagingObjects().catch((error) => {
        logger.warn({ err: error }, "failed to clean orphan staging objects");
        return 0;
    });
    if (orphanCount > 0) {
        logger.info({ orphanCount }, "cleaned orphan staging objects");
    }

    const verifiedCount = await sampleVerifyMirrorStates().catch((error) => {
        logger.warn({ err: error }, "failed to sample-verify mirror states");
        return 0;
    });
    if (verifiedCount > 0) {
        logger.info({ verifiedCount }, "sample-verified ready HTTP mirrors");
    }

    const repoCleanup = await cleanupRetiredRepoObjects().catch((error) => {
        logger.warn({ err: error }, "failed to clean retired repo objects");
        return { packagesCleaned: 0, snapshotsCleaned: 0 };
    });
    if (repoCleanup.packagesCleaned > 0 || repoCleanup.snapshotsCleaned > 0) {
        logger.info(repoCleanup, "cleaned expired retired repo packages and superseded snapshots");
    }
}
