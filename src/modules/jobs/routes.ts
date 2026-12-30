import { getDb } from "@/infrastructure/db";
import { ApiError } from "@/infrastructure/http/errors";
import type { AppEnv } from "@/infrastructure/http/middleware";
import { enforceRate } from "@/infrastructure/http/rate-limit";
import { errorResponses } from "@/infrastructure/http/schemas";
import { watchAccess } from "@/modules/access/notifications";
import { requireProjectRole } from "@/modules/projects/service";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { streamSSE } from "hono/streaming";

import { acquireSseSlot, isLiveSession, subscribeJobEvents } from "./events";
import { JobParamsSchema, type JobResponse, JobSchema } from "./schemas";
import { cancelJob, getJob, retryJob, toJobDto } from "./service";

const tags = ["Jobs"];

const getJobRoute = createRoute({
    method: "get",
    path: "/{orgId}/projects/{projectId}/jobs/{jobId}",
    tags,
    operationId: "getJob",
    summary: "获取任务快照",
    request: { params: JobParamsSchema },
    responses: {
        200: {
            description: "任务快照",
            content: { "application/json": { schema: JobSchema } },
        },
        ...errorResponses,
    },
});

const cancelJobRoute = createRoute({
    method: "post",
    path: "/{orgId}/projects/{projectId}/jobs/{jobId}/cancellations",
    tags,
    operationId: "cancelJob",
    summary: "请求取消任务",
    request: { params: JobParamsSchema },
    responses: {
        202: {
            description: "取消请求已记录",
            content: { "application/json": { schema: JobSchema } },
        },
        ...errorResponses,
    },
});

const retryJobRoute = createRoute({
    method: "post",
    path: "/{orgId}/projects/{projectId}/jobs/{jobId}/retries",
    tags,
    operationId: "retryJob",
    summary: "重试任务",
    request: { params: JobParamsSchema },
    responses: {
        202: {
            description: "任务已重新排队",
            content: { "application/json": { schema: JobSchema } },
        },
        ...errorResponses,
    },
});

const eventsRoute = createRoute({
    method: "get",
    path: "/{orgId}/projects/{projectId}/jobs/{jobId}/events",
    tags,
    operationId: "streamJobEvents",
    summary: "订阅任务事件",
    request: { params: JobParamsSchema },
    responses: {
        200: {
            description: "SSE 任务快照流",
            content: {
                "text/event-stream": {
                    schema: z.string(),
                },
            },
        },
        ...errorResponses,
    },
});

export function createJobRoutes() {
    const app = new OpenAPIHono<AppEnv>();

    app.openapi(getJobRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, jobId } = c.req.valid("param");
        await requireProjectRole(session.user.id, orgId, projectId, "viewer");
        const job = await getJob(getDb(), projectId, jobId);
        if (!job) {
            throw ApiError.notFound("JOB_NOT_FOUND", "任务不存在");
        }
        return c.json(toJobDto(job), 200);
    });

    app.openapi(cancelJobRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, jobId } = c.req.valid("param");
        await requireProjectRole(session.user.id, orgId, projectId, "editor");
        const job = await cancelJob({
            projectId,
            jobId,
            organizationId: orgId,
            userId: session.user.id,
            requestId: c.get("requestId"),
        });
        return c.json(job, 202);
    });

    app.openapi(retryJobRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, jobId } = c.req.valid("param");
        await requireProjectRole(session.user.id, orgId, projectId, "editor");
        const job = await retryJob({
            projectId,
            jobId,
            organizationId: orgId,
            userId: session.user.id,
            requestId: c.get("requestId"),
        });
        return c.json(job, 202);
    });

    app.openapi(eventsRoute, async (c) => {
        const session = c.get("session");
        await enforceRate("sse_connect", session.user.id, 60);
        const { orgId, projectId, jobId } = c.req.valid("param");
        await requireProjectRole(session.user.id, orgId, projectId, "viewer");
        const db = getDb();
        const initial = await getJob(db, projectId, jobId);
        if (!initial) {
            throw ApiError.notFound("JOB_NOT_FOUND", "任务不存在");
        }

        const releaseSlot = acquireSseSlot(session.user.id);
        c.header("cache-control", "no-store");
        c.header("x-accel-buffering", "no");

        try {
            return streamSSE(c, async (stream) => {
                let wakeResolver: (() => void) | null = null;
                let hasPendingWake = false;

                const triggerWake = () => {
                    if (wakeResolver) {
                        const resolve = wakeResolver;
                        wakeResolver = null;
                        resolve();
                    } else {
                        hasPendingWake = true;
                    }
                };

                const unsubscribe = subscribeJobEvents(jobId, triggerWake);
                let recheck = false;
                const unwatch = watchAccess(session.user.id, orgId, () => {
                    recheck = true;
                    triggerWake();
                });
                const abort = () => stream.abort();
                c.req.raw.signal.addEventListener("abort", abort, { once: true });
                stream.onAbort(() => {
                    releaseSlot();
                    triggerWake();
                });
                if (c.req.raw.signal.aborted) {
                    abort();
                }
                const write = async (send: Promise<unknown>) => {
                    const timer = setTimeout(abort, 15_000);
                    try {
                        await send;
                    } finally {
                        clearTimeout(timer);
                    }
                };

                const waitForNextSignal = (timeoutMs: number) => {
                    if (hasPendingWake || stream.aborted) {
                        hasPendingWake = false;
                        return Promise.resolve();
                    }
                    return new Promise<void>((resolve) => {
                        const timer = setTimeout(() => {
                            wakeResolver = null;
                            resolve();
                        }, timeoutMs);
                        wakeResolver = () => {
                            clearTimeout(timer);
                            resolve();
                        };
                    });
                };

                const revoked = () =>
                    write(
                        stream.writeSSE({
                            event: "revoked",
                            data: JSON.stringify({ code: "ACCESS_REVOKED" }),
                        }),
                    );
                try {
                    let lastRevision = 0;
                    let lastHeartbeat = Date.now();
                    while (!stream.aborted) {
                        const job = await getJob(db, projectId, jobId);
                        if (
                            recheck
                            || !job
                            || job.revision !== lastRevision
                            || Date.now() - lastHeartbeat >= 15_000
                        ) {
                            recheck = false;
                            try {
                                if (!(await isLiveSession(session.user.id, session.session.id))) {
                                    await revoked();
                                    return;
                                }
                                await requireProjectRole(
                                    session.user.id,
                                    orgId,
                                    projectId,
                                    "viewer",
                                );
                            } catch (error) {
                                if (error instanceof ApiError) {
                                    if (error.status < 500) {
                                        await revoked();
                                    }
                                    return;
                                }
                                throw error;
                            }
                            if (recheck || stream.aborted) {
                                continue;
                            }
                        }
                        if (!job) {
                            await write(
                                stream.writeSSE({
                                    event: "error",
                                    data: JSON.stringify({ code: "JOB_NOT_FOUND" }),
                                }),
                            );
                            return;
                        }
                        if (job.revision !== lastRevision) {
                            lastRevision = job.revision;
                            const data = JSON.stringify(toJobDto(job) satisfies JobResponse);
                            if (Buffer.byteLength(data) > 256 * 1024) {
                                await write(
                                    stream.writeSSE({
                                        event: "error",
                                        data: JSON.stringify({ code: "SNAPSHOT_TOO_LARGE" }),
                                    }),
                                );
                                return;
                            }
                            await write(
                                stream.writeSSE({
                                    event: "snapshot",
                                    id: String(job.revision),
                                    data,
                                }),
                            );
                        }
                        if (["succeeded", "failed", "cancelled"].includes(job.state)) {
                            return;
                        }
                        if (Date.now() - lastHeartbeat >= 15_000) {
                            lastHeartbeat = Date.now();
                            await write(stream.write(": ping\n\n"));
                        }
                        await waitForNextSignal(5_000);
                    }
                } finally {
                    c.req.raw.signal.removeEventListener("abort", abort);
                    unwatch();
                    unsubscribe();
                    releaseSlot();
                }
            });
        } catch (error) {
            releaseSlot();
            throw error;
        }
    });

    return app;
}
