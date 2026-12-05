import type { AppEnv } from "@/infrastructure/http/middleware";
import { errorResponses } from "@/infrastructure/http/schemas";
import { createRoute, OpenAPIHono } from "@hono/zod-openapi";

import { AuditLogListSchema, AuditLogQuerySchema, AuditOrgParamsSchema } from "./schemas";
import { listOrganizationAuditLogs } from "./service";

const tags = ["Audit"];

const listAuditLogsRoute = createRoute({
    method: "get",
    path: "/{orgId}/audit-logs",
    tags,
    operationId: "listOrganizationAuditLogs",
    summary: "查询组织审计日志",
    request: {
        params: AuditOrgParamsSchema,
        query: AuditLogQuerySchema,
    },
    responses: {
        200: {
            description: "审计日志列表",
            content: { "application/json": { schema: AuditLogListSchema } },
        },
        ...errorResponses,
    },
});

export function createAuditRoutes() {
    const app = new OpenAPIHono<AppEnv>();

    app.openapi(listAuditLogsRoute, async (c) => {
        const session = c.get("session");
        const { orgId } = c.req.valid("param");
        const query = c.req.valid("query");
        const result = await listOrganizationAuditLogs(session.user.id, orgId, query);
        return c.json(result, 200);
    });

    return app;
}
