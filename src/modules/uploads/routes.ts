import { ApiError } from "@/infrastructure/http/errors";
import {
    abortIdempotency,
    beginIdempotency,
    completeIdempotency,
} from "@/infrastructure/http/idempotency";
import type { AppEnv } from "@/infrastructure/http/middleware";
import { errorResponses } from "@/infrastructure/http/schemas";
import { getStagingBucket, putObject } from "@/infrastructure/storage/s3";
import { JobSchema } from "@/modules/jobs/schemas";
import { toJobDto } from "@/modules/jobs/service";
import { ProjectParamsSchema } from "@/modules/projects/schemas";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { Readable } from "node:stream";

import {
    CompleteUploadSchema,
    CreateUploadSessionSchema,
    PartUrlsSchema,
    UploadSessionParamsSchema,
    UploadSessionSchema,
} from "./schemas";
import {
    abortUploadSession,
    completeUploadSession,
    createUploadSession,
    getUploadPartUrls,
    getUploadSession,
    markSessionUploading,
} from "./service";

const tags = ["Uploads"];

const createSessionRoute = createRoute({
    method: "post",
    path: "/{orgId}/projects/{projectId}/upload-sessions",
    tags,
    operationId: "createUploadSession",
    summary: "创建上传会话",
    request: {
        params: ProjectParamsSchema,
        body: { content: { "application/json": { schema: CreateUploadSessionSchema } } },
    },
    responses: {
        201: {
            description: "上传会话和预签名分片",
            content: {
                "application/json": {
                    schema: UploadSessionSchema.extend({
                        upload: z.object({
                            mode: z.enum(["presigned", "server"]),
                            uploadId: z.string().nullable(),
                            parts: z.array(
                                z.object({
                                    partNumber: z.number().int(),
                                    url: z.string(),
                                }),
                            ),
                        }),
                    }),
                },
            },
        },
        ...errorResponses,
    },
});

const getSessionRoute = createRoute({
    method: "get",
    path: "/{orgId}/projects/{projectId}/upload-sessions/{sessionId}",
    tags,
    operationId: "getUploadSession",
    summary: "获取上传会话",
    request: { params: UploadSessionParamsSchema },
    responses: {
        200: {
            description: "上传会话",
            content: { "application/json": { schema: UploadSessionSchema } },
        },
        ...errorResponses,
    },
});

const partUrlsRoute = createRoute({
    method: "post",
    path: "/{orgId}/projects/{projectId}/upload-sessions/{sessionId}/part-urls",
    tags,
    operationId: "createUploadPartUrls",
    summary: "刷新分片预签名地址",
    request: {
        params: UploadSessionParamsSchema,
        body: { content: { "application/json": { schema: PartUrlsSchema } } },
    },
    responses: {
        200: {
            description: "分片地址",
            content: {
                "application/json": {
                    schema: z.object({
                        parts: z.array(
                            z.object({
                                partNumber: z.number().int(),
                                url: z.string(),
                            }),
                        ),
                    }),
                },
            },
        },
        ...errorResponses,
    },
});

const completeRoute = createRoute({
    method: "post",
    path: "/{orgId}/projects/{projectId}/upload-sessions/{sessionId}/completions",
    tags,
    operationId: "completeUploadSession",
    summary: "完成上传并创建校验任务",
    request: {
        params: UploadSessionParamsSchema,
        body: { content: { "application/json": { schema: CompleteUploadSchema } } },
    },
    responses: {
        202: {
            description: "校验任务",
            content: {
                "application/json": {
                    schema: UploadSessionSchema.extend({ job: JobSchema }),
                },
            },
        },
        ...errorResponses,
    },
});

const abortRoute = createRoute({
    method: "post",
    path: "/{orgId}/projects/{projectId}/upload-sessions/{sessionId}/aborts",
    tags,
    operationId: "abortUploadSession",
    summary: "中止上传",
    request: { params: UploadSessionParamsSchema },
    responses: {
        204: { description: "已中止" },
        ...errorResponses,
    },
});

export function createUploadRoutes() {
    const app = new OpenAPIHono<AppEnv>();

    app.openapi(createSessionRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId } = c.req.valid("param");
        const body = c.req.valid("json");
        const idem = await beginIdempotency({
            organizationId: orgId,
            actorUserId: session.user.id,
            method: c.req.method,
            path: c.req.path,
            key: c.req.header("idempotency-key"),
            body,
        });
        if (idem?.replay) {
            return c.json(idem.replay.body as never, idem.replay.status as 201);
        }
        try {
            const created = await createUploadSession({
                userId: session.user.id,
                organizationId: orgId,
                projectId,
                body,
                requestId: c.get("requestId") ?? null,
            });
            const payload = { ...created.session, upload: created.upload };
            if (idem) {
                await completeIdempotency({
                    recordId: idem.recordId,
                    status: 201,
                    body: payload,
                });
            }
            return c.json(payload, 201, {
                location: `/api/v3/organizations/${orgId}/projects/${projectId}/upload-sessions/${created.session.id}`,
            });
        } catch (error) {
            if (idem) {
                await abortIdempotency(idem.recordId);
            }
            throw error;
        }
    });

    app.openapi(getSessionRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, sessionId } = c.req.valid("param");
        const row = await getUploadSession(session.user.id, orgId, projectId, sessionId);
        return c.json({
            id: row.id,
            purpose: row.purpose,
            state: row.state,
            fileName: row.fileName,
            size: row.declaredSize,
            sha256: row.declaredSha256,
            partSize: row.partSize,
            partCount: row.partCount,
            expiresAt: row.expiresAt.toISOString(),
            createdAt: row.createdAt.toISOString(),
        }, 200);
    });

    app.openapi(partUrlsRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, sessionId } = c.req.valid("param");
        const { partNumbers } = c.req.valid("json");
        const parts = await getUploadPartUrls({
            userId: session.user.id,
            organizationId: orgId,
            projectId,
            sessionId,
            partNumbers,
        });
        return c.json({ parts }, 200);
    });

    app.openapi(completeRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, sessionId } = c.req.valid("param");
        const body = c.req.valid("json");
        const idem = await beginIdempotency({
            organizationId: orgId,
            actorUserId: session.user.id,
            method: c.req.method,
            path: c.req.path,
            key: c.req.header("idempotency-key"),
            body,
        });
        if (idem?.replay) {
            return c.json(idem.replay.body as never, idem.replay.status as 202);
        }
        try {
            const result = await completeUploadSession({
                userId: session.user.id,
                organizationId: orgId,
                projectId,
                sessionId,
                body,
                requestId: c.get("requestId") ?? null,
            });
            const payload = {
                id: result.session.id,
                purpose: result.session.purpose,
                state: result.session.state,
                fileName: result.session.fileName,
                size: result.session.size,
                sha256: result.session.sha256,
                partSize: result.session.partSize,
                partCount: result.session.partCount,
                expiresAt: result.session.expiresAt,
                createdAt: result.session.createdAt,
                job: toJobDto(result.job),
            };
            if (idem) {
                await completeIdempotency({
                    recordId: idem.recordId,
                    status: 202,
                    body: payload,
                });
            }
            return c.json(payload, 202, {
                location: `/api/v3/organizations/${orgId}/projects/${projectId}/jobs/${result.job.id}`,
            });
        } catch (error) {
            if (idem) {
                await abortIdempotency(idem.recordId);
            }
            throw error;
        }
    });

    app.openapi(abortRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, sessionId } = c.req.valid("param");
        await abortUploadSession({
            userId: session.user.id,
            organizationId: orgId,
            projectId,
            sessionId,
            requestId: c.get("requestId") ?? null,
        });
        return c.body(null, 204);
    });

    app.post("/:orgId/projects/:projectId/upload-sessions/:sessionId/content", async (c) => {
        const session = c.get("session");
        const { orgId, projectId, sessionId } = c.req.param();
        const row = await getUploadSession(session.user.id, orgId, projectId, sessionId);
        if (row.state !== "created" && row.state !== "uploading") {
            throw ApiError.conflict("UPLOAD_SESSION_NOT_ACTIVE", "上传会话已结束");
        }
        const contentLength = Number(c.req.header("content-length") ?? "0");
        if (!contentLength || contentLength !== row.declaredSize) {
            throw ApiError.badRequest("UPLOAD_SIZE_INVALID", "Content-Length 必须等于声明大小");
        }
        const body = c.req.raw.body;
        if (!body) {
            throw ApiError.badRequest("UPLOAD_BODY_REQUIRED", "缺少请求体");
        }
        await markSessionUploading(row.id);
        await putObject({
            bucket: getStagingBucket(),
            key: row.stagingKey,
            body: Readable.fromWeb(body as never),
            contentType: "application/octet-stream",
        });
        const result = await completeUploadSession({
            userId: session.user.id,
            organizationId: orgId,
            projectId,
            sessionId,
            body: {},
            requestId: c.get("requestId") ?? null,
        });
        return c.json({ job: toJobDto(result.job) }, 202);
    });

    return app;
}
