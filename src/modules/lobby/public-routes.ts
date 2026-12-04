import type { AppEnv } from "@/infrastructure/http/middleware";
import { errorResponses, problemContent } from "@/infrastructure/http/schemas";
import { createRoute, OpenAPIHono } from "@hono/zod-openapi";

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
        ...errorResponses,
    },
});

const heartbeatRoute = createRoute({
    method: "post",
    path: "/{org}/{project}/lobby/services/{serviceSlug}/heartbeat",
    tags,
    operationId: "submitLobbyHeartbeat",
    summary: "提交大厅服务心跳",
    request: {
        params: PublicHeartbeatParamsSchema,
        body: { content: { "application/json": { schema: HeartbeatSchema } } },
    },
    responses: {
        200: {
            description: "心跳已接收",
            content: { "application/json": { schema: HeartbeatReceiptSchema } },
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

        return c.json(result.status, 200, {
            "cache-control": result.cacheable
                ? "public, max-age=15, stale-while-revalidate=15"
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
