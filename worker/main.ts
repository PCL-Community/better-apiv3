import { closeDatabase } from "@/infrastructure/db";
import { getEnv } from "@/infrastructure/env";
import { getLogger } from "@/infrastructure/http/logger";
import {
    claimJob,
    completeJob,
    failJob,
    heartbeatJob,
    markJobCancelled,
    recoverStaleJobs,
    releaseDispatch,
    takeDispatchBatch,
} from "@/modules/jobs/service";
import { cleanupExpiredSessions } from "@/modules/uploads/service";
import { Queue, Worker } from "bullmq";
import IORedis from "ioredis";
import { hostname } from "node:os";
import { CancelledJobError, JobError } from "./lib/errors";
import { processCleanupUploadSessions } from "./processors/cleanup-upload-sessions";
import { processMirrorObject } from "./processors/mirror-object";
import { processPrepareManifest } from "./processors/prepare-manifest";
import { processVerifyArtifact } from "./processors/verify-artifact";
import { processVerifyDelta } from "./processors/verify-delta";

const QUEUE_NAME = "better-apiv3-jobs";
const logger = getLogger();
const workerId = `${hostname()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;

async function sleep(ms: number): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, ms));
}

async function main(): Promise<void> {
    const redisUrl = getEnv().REDIS_URL;
    if (!redisUrl) {
        throw new Error("REDIS_URL is required for the worker");
    }
    const connection = new IORedis(redisUrl, {
        maxRetriesPerRequest: null,
        enableReadyCheck: false,
    });
    const queue = new Queue(QUEUE_NAME, { connection });
    let stopping = false;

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
            const heartbeat = setInterval(() => {
                void heartbeatJob({ jobId, generation, workerId }).then((ok) => {
                    if (!ok) {
                        logger.warn({ jobId, generation }, "job lease lost");
                    }
                });
            }, 15_000);
            const context = {
                jobId,
                generation,
                workerId,
                projectId: job.projectId,
                organizationId: job.organizationId,
                payload: job.payload,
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
                    default:
                        throw new JobError("JOB_KIND_UNSUPPORTED", "不支持的任务类型", false);
                }
                await completeJob({ jobId, generation, result });
                logger.info({ jobId, generation, kind: job.kind }, "job succeeded");
            } catch (error) {
                if (error instanceof CancelledJobError) {
                    await markJobCancelled({ jobId, generation });
                    logger.info({ jobId, generation }, "job cancelled");
                    return;
                }
                if (error instanceof JobError) {
                    await failJob({
                        jobId,
                        generation,
                        errorCode: error.code,
                        errorMessage: error.message,
                        retryable: error.retryable,
                    });
                    logger.warn(
                        { jobId, generation, code: error.code, retryable: error.retryable },
                        "job failed",
                    );
                    return;
                }
                await failJob({
                    jobId,
                    generation,
                    errorCode: "JOB_INTERNAL_ERROR",
                    errorMessage: error instanceof Error
                        ? error.message
                        : "unknown job error",
                    retryable: true,
                });
                logger.error({ err: error, jobId, generation }, "job crashed");
            } finally {
                clearInterval(heartbeat);
            }
        },
        {
            connection,
            concurrency: getEnv().WORKER_CONCURRENCY,
        },
    );

    worker.on("error", (error) => {
        logger.error({ err: error }, "bullmq worker error");
    });

    const cleanupTimer = setInterval(() => {
        void cleanupExpiredSessions().catch((error) => {
            logger.warn({ err: error }, "failed to clean expired upload sessions");
        });
    }, 10 * 60_000);

    const shutdown = async (signal: string) => {
        logger.info({ signal }, "worker shutting down");
        stopping = true;
        clearInterval(cleanupTimer);
        await worker.close().catch(() => undefined);
        await queue.close().catch(() => undefined);
        await dispatchLoop.catch(() => undefined);
        await connection.quit().catch(() => undefined);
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
