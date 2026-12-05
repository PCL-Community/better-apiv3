import { getDb, getPoolStats } from "@/infrastructure/db";
import {
    channelManifestPointers,
    channels,
    jobs,
    manifestPublications,
    projects,
    projectTargets,
} from "@/infrastructure/db/schema";
import { cleanupExpiredIdempotencyRecords } from "@/infrastructure/http/idempotency";
import { getLogger } from "@/infrastructure/http/logger";
import { getMetrics } from "@/infrastructure/metrics";
import { retryDueMirrorStates, sampleVerifyMirrorStates } from "@/modules/mirrors/sync";
import { cleanupExpiredSessions, cleanupOrphanStagingObjects } from "@/modules/uploads/service";
import { eq, sql } from "drizzle-orm";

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
        .where(sql`${jobs.state} IN ('queued', 'running')`)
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
}
