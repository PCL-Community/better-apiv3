import { cacheMaxAgeUntil } from "@/infrastructure/http/cache";
import { ApiError } from "@/infrastructure/http/errors";
import type { AppEnv } from "@/infrastructure/http/middleware";
import { errorResponses, problemContent } from "@/infrastructure/http/schemas";
import { createRoute, OpenAPIHono } from "@hono/zod-openapi";
import { bodyLimit } from "hono/body-limit";

import {
    HeartbeatReceiptSchema,
    HeartbeatSchema,
    PublicHeartbeatParamsSchema,
    PublicLobbyParamsSchema,
    PublicLobbyStatusSchema,
} from "./schemas";
import { getPublicLobbyStatus, recordHeartbeat } from "./service";

const tags = ["Lobby"];

const rateLimited = {
    429: {
        description: "请求过于频繁",
        content: problemContent,
    },
} as const;

const statusRoute = createRoute({
    method: "get",
    path: "/{org}/{project}/lobby/status",
    tags,
    operationId: "getPublicLobbyStatus",
    summary: "获取项目大厅聚合状态",
    request: { params: PublicLobbyParamsSchema },
    responses: {
        200: {
            description: "大厅状态",
            content: { "application/json": { schema: PublicLobbyStatusSchema } },
        },
        304: { description: "内容未变更" },
        ...errorResponses,
    },
});

const heartbeatRoute = createRoute({
    method: "post",
    path: "/{org}/{project}/lobby/services/{serviceSlug}/heartbeat",
    tags,
    operationId: "submitLobbyHeartbeat",
    summary: "提交大厅服务心跳",
    middleware: bodyLimit({
        maxSize: 8 * 1024,
        onError: () => {
            throw new ApiError(413, "PAYLOAD_TOO_LARGE", "心跳请求体不能超过 8 KiB");
        },
    }),
    request: {
        params: PublicHeartbeatParamsSchema,
        body: { content: { "application/json": { schema: HeartbeatSchema } } },
    },
    responses: {
        200: {
            description: "心跳已接收",
            content: { "application/json": { schema: HeartbeatReceiptSchema } },
        },
        413: {
            description: "心跳请求体超过 8 KiB",
            content: problemContent,
        },
        ...errorResponses,
        ...rateLimited,
    },
});

export function createLobbyPublicRoutes() {
    const app = new OpenAPIHono<AppEnv>();

    app.openapi(statusRoute, async (c) => {
        const { org, project } = c.req.valid("param");
        const result = await getPublicLobbyStatus(org, project);

        const deadline = result.status.validUntil
            ? new Date(result.status.validUntil)
            : null;
        const maxAge = cacheMaxAgeUntil(deadline, new Date(), 15);
        return c.json(result.status, 200, {
            "cache-control": result.cacheable
                ? `public, max-age=${maxAge}, must-revalidate`
                : "no-store",
        });
    });

    app.openapi(heartbeatRoute, async (c) => {
        const { org, project, serviceSlug } = c.req.valid("param");
        const receipt = await recordHeartbeat({
            orgSlug: org,
            projectSlug: project,
            serviceSlug,
            authorization: c.req.header("authorization") ?? null,
            body: c.req.valid("json"),
        });

        return c.json(receipt, 200, { "cache-control": "no-store" });
    });

    return app;
}
