import { closeDatabase, getPool } from "@/infrastructure/db";
import { getEnv } from "@/infrastructure/env";
import { getLogger } from "@/infrastructure/http/logger";
import { getMetrics } from "@/infrastructure/metrics";
import { closeRedis } from "@/infrastructure/redis";
import {
    claimJob,
    completeJob,
    failJob,
    heartbeatJob,
    isCancellationRequested,
    markJobCancelled,
    recoverStaleJobs,
    releaseDispatch,
    takeDispatchBatch,
} from "@/modules/jobs/service";
import { Queue, Worker } from "bullmq";
import IORedis from "ioredis";
import { timingSafeEqual } from "node:crypto";
import { createServer, type Server } from "node:http";
import { hostname } from "node:os";
import { CancelledJobError, JobError } from "./lib/errors";
import { createDependencyProbe } from "./lib/readiness";
import { processBuildRepoSnapshot } from "./processors/build-repo-snapshot";
import { processCleanupUploadSessions } from "./processors/cleanup-upload-sessions";
import { runHourlyMaintenanceTick, runMaintenanceTick } from "./processors/maintenance";
import { processMirrorObject } from "./processors/mirror-object";
import { processPrepareManifest } from "./processors/prepare-manifest";
import { processPrepareSparkle } from "./processors/prepare-sparkle";
import { processVerifyArtifact } from "./processors/verify-artifact";
import { processVerifyDelta } from "./processors/verify-delta";
import { processVerifyRepoPackage } from "./processors/verify-repo-package";

const QUEUE_NAME = "better-apiv3-jobs";
const logger = getLogger();
const workerId = `${hostname()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;

async function sleep(ms: number): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, ms));
}

function isMetricsAuthorized(authHeader: string | undefined, expectedToken: string): boolean {
    if (!authHeader?.startsWith("Bearer ")) {
        return false;
    }
    const provided = Buffer.from(authHeader.slice("Bearer ".length), "utf8");
    const expected = Buffer.from(expectedToken, "utf8");
    if (provided.length !== expected.length) {
        return false;
    }
    return timingSafeEqual(provided, expected);
}

function startMetricsServer(port: number, connection: IORedis): Server {
    const checkPostgres = createDependencyProbe(() => {
        const probe = { text: "SELECT 1", query_timeout: 1_500 };
        return getPool().query(probe);
    });
    const checkRedis = createDependencyProbe(() => connection.ping());
    const server = createServer((req, res) => {
        void (
            async () => {
                const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;

                if (pathname === "/healthz") {
                    res.writeHead(200, {
                        "content-type": "application/json",
                        "cache-control": "no-store",
                    });
                    res.end(JSON.stringify({
                        status: "ok",
                        workerId,
                        time: new Date().toISOString(),
                    }));
                    return;
                }

                if (pathname === "/readyz") {
                    const [postgres, redis] = await Promise.all([
                        checkPostgres(),
                        connection.status === "ready" ? checkRedis() : "error",
                    ]);
                    const ready = postgres === "ok" && redis === "ok";
                    res.writeHead(ready
                        ? 200
                        : 503, {
                        "content-type": "application/json",
                        "cache-control": "no-store",
                    });
                    res.end(
                        JSON.stringify({
                            status: ready
                                ? "ready"
                                : "degraded",
                            checks: { postgres, redis },
                            workerId,
                            time: new Date().toISOString(),
                        }),
                    );
                    return;
                }

                if (pathname === "/metrics") {
                    const token = getEnv().INTERNAL_METRICS_TOKEN;
                    if (token && !isMetricsAuthorized(req.headers.authorization, token)) {
                        res.writeHead(401, {
                            "content-type": "text/plain",
                            "cache-control": "no-store",
                            "www-authenticate": "Bearer realm=\"metrics\"",
                        });
                        res.end("Unauthorized");
                        return;
                    }
                    res.writeHead(200, {
                        "content-type": "text/plain; version=0.0.4; charset=utf-8",
                        "cache-control": "no-store",
                    });
                    res.end(getMetrics().render());
                    return;
                }

                res.writeHead(404, { "content-type": "text/plain" });
                res.end("Not Found");
            }
        )().catch((error) => {
            logger.error({ err: error, url: req.url }, "worker observability request error");
            if (!res.headersSent) {
                res.writeHead(500, { "content-type": "text/plain", "cache-control": "no-store" });
                res.end("Internal Server Error");
            } else if (!res.writableEnded) {
                res.end();
            }
        });
    });

    server.listen(port, "0.0.0.0", () => {
        logger.info({ port, workerId }, "worker observability server listening");
    });
    return server;
}

async function main(): Promise<void> {
    const env = getEnv();
    const redisUrl = env.REDIS_URL;
    if (!redisUrl) {
        throw new Error("REDIS_URL is required for the worker");
    }
    const connection = new IORedis(redisUrl, {
        maxRetriesPerRequest: null,
        enableReadyCheck: false,
    });
    const queue = new Queue(QUEUE_NAME, { connection });
    const metrics = getMetrics();
    let stopping = false;

    const metricsServer =
        env.WORKER_METRICS_PORT > 0
            ? startMetricsServer(env.WORKER_METRICS_PORT, connection)
            : null;

    const dispatchLoop = (
        async () => {
            while (!stopping) {
                try {
                    await recoverStaleJobs();
                    const dispatches = await takeDispatchBatch();
                    for (const dispatch of dispatches) {
                        try {
                            await queue.add(
                                "job",
                                dispatch,
                                {
                                    jobId: `${dispatch.jobId}-${dispatch.generation}`,
                                    removeOnComplete: true,
                                    removeOnFail: true,
                                    attempts: 1,
                                },
                            );
                            logger.info(
                                { jobId: dispatch.jobId, generation: dispatch.generation },
                                "job dispatched",
                            );
                        } catch (error) {
                            logger.warn(
                                { err: error, jobId: dispatch.jobId },
                                "failed to enqueue job",
                            );
                            await releaseDispatch({
                                jobId: dispatch.jobId,
                                generation: dispatch.generation,
                                retryDelayMs: 30_000,
                            });
                        }
                    }
                    metrics.workerLastDispatchTimestampSeconds.set(Math.floor(Date.now() / 1000));
                } catch (error) {
                    logger.error({ err: error }, "dispatch loop error");
                }
                await sleep(1_000);
            }
        }
    )();

    const worker = new Worker(
        QUEUE_NAME,
        async (bullJob) => {
            const jobId = String(bullJob.data.jobId);
            const generation = Number(bullJob.data.generation);
            const job = await claimJob({ jobId, generation, workerId });
            if (!job) {
                logger.info({ jobId, generation }, "job skipped, already claimed");
                return;
            }
            const startedAt = Date.now();
            const abortController = new AbortController();
            const heartbeat = setInterval(() => {
                void heartbeatJob({ jobId, generation, workerId })
                    .then((ok) => {
                        if (!ok) {
                            logger.warn({ jobId, generation }, "job lease lost");
                            abortController.abort(new Error("JOB_LEASE_LOST"));
                        }
                    })
                    .catch((error) => {
                        logger.warn({ err: error, jobId, generation }, "job heartbeat failed");
                    });
                void isCancellationRequested({ jobId, generation })
                    .then((cancelled) => {
                        if (cancelled) {
                            abortController.abort(new CancelledJobError());
                        }
                    })
                    .catch((error) => {
                        logger.warn(
                            { err: error, jobId, generation },
                            "job cancellation check failed",
                        );
                    });
            }, Math.min(15_000, Math.floor(env.JOB_LEASE_SECONDS * 1000 / 3)));
            const context = {
                jobId,
                generation,
                workerId,
                projectId: job.projectId,
                organizationId: job.organizationId,
                payload: job.payload,
                signal: abortController.signal,
            };
            try {
                let result: Record<string, unknown>;
                switch (job.kind) {
                    case "verify_artifact":
                        result = await processVerifyArtifact(context);
                        break;
                    case "verify_delta":
                        result = await processVerifyDelta(context);
                        break;
                    case "mirror_object":
                        result = await processMirrorObject(context);
                        break;
                    case "cleanup_upload_sessions":
                        result = await processCleanupUploadSessions();
                        break;
                    case "prepare_manifest":
                        result = await processPrepareManifest(context);
                        break;
                    case "prepare_sparkle":
                        result = await processPrepareSparkle(context);
                        break;
                    case "verify_repo_package":
                        result = await processVerifyRepoPackage(context);
                        break;
                    case "build_repo_snapshot":
                        result = await processBuildRepoSnapshot(context);
                        break;
                    default:
                        throw new JobError("JOB_KIND_UNSUPPORTED", "不支持的任务类型", false);
                }
                if (!await completeJob({ jobId, generation, result })) {
                    logger.warn({ jobId, generation }, "job completion ignored after lease loss");
                    return;
                }
                metrics.jobsProcessedTotal.inc({ kind: job.kind, outcome: "succeeded" });
                metrics.jobsDurationSeconds.observe((
                                                        Date.now() - startedAt
                                                    ) / 1000, {
                    kind: job.kind,
                    outcome: "succeeded",
                });
                logger.info({ jobId, generation, kind: job.kind }, "job succeeded");
            } catch (error) {
                const durationSec = (
                                        Date.now() - startedAt
                                    ) / 1000;
                if (error instanceof CancelledJobError) {
                    if (!await markJobCancelled({ jobId, generation })) {
                        return;
                    }
                    metrics.jobsProcessedTotal.inc({ kind: job.kind, outcome: "cancelled" });
                    metrics.jobsDurationSeconds.observe(durationSec, {
                        kind: job.kind,
                        outcome: "cancelled",
                    });
                    logger.info({ jobId, generation }, "job cancelled");
                    return;
                }
                if (error instanceof JobError) {
                    const changed = await failJob({
                        jobId,
                        generation,
                        errorCode: error.code,
                        errorMessage: error.message,
                        retryable: error.retryable,
                    });
                    if (!changed) {
                        return;
                    }
                    metrics.jobsProcessedTotal.inc({ kind: job.kind, outcome: "failed" });
                    metrics.jobsDurationSeconds.observe(durationSec, {
                        kind: job.kind,
                        outcome: "failed",
                    });
                    logger.warn(
                        { jobId, generation, code: error.code, retryable: error.retryable },
                        "job failed",
                    );
                    return;
                }
                const changed = await failJob({
                    jobId,
                    generation,
                    errorCode: "JOB_INTERNAL_ERROR",
                    errorMessage: error instanceof Error
                        ? error.message
                        : "unknown job error",
                    retryable: true,
                });
                if (!changed) {
                    return;
                }
                metrics.jobsProcessedTotal.inc({ kind: job.kind, outcome: "crashed" });
                metrics.jobsDurationSeconds.observe(durationSec, {
                    kind: job.kind,
                    outcome: "crashed",
                });
                logger.error({ err: error, jobId, generation }, "job crashed");
            } finally {
                clearInterval(heartbeat);
            }
        },
        {
            connection,
            concurrency: env.WORKER_CONCURRENCY,
        },
    );

    worker.on("error", (error) => {
        logger.error({ err: error }, "bullmq worker error");
    });

    // Run initial maintenance pass shortly after boot, then every 60s
    void runMaintenanceTick();
    const maintenanceTimer = setInterval(() => {
        void runMaintenanceTick();
    }, 60_000);

    const hourlyMaintenanceTimer = setInterval(() => {
        void runHourlyMaintenanceTick();
    }, 60 * 60_000);

    const shutdown = async (signal: string) => {
        logger.info({ signal }, "worker shutting down");
        stopping = true;
        clearInterval(maintenanceTimer);
        clearInterval(hourlyMaintenanceTimer);
        if (metricsServer) {
            await new Promise<void>((resolve) => metricsServer.close(() => resolve()));
        }
        await worker.close().catch(() => undefined);
        await queue.close().catch(() => undefined);
        await dispatchLoop.catch(() => undefined);
        await connection.quit().catch(() => undefined);
        await closeRedis();
        await closeDatabase();
        process.exit(0);
    };
    process.on("SIGINT", () => void shutdown("SIGINT"));
    process.on("SIGTERM", () => void shutdown("SIGTERM"));

    logger.info({ workerId, queue: QUEUE_NAME }, "worker started");
}

main().catch(async (error) => {
    logger.error({ err: error }, "worker failed to start");
    await closeDatabase();
    process.exit(1);
});
