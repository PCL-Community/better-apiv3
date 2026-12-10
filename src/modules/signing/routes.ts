import type { AppEnv } from "@/infrastructure/http/middleware";
import { errorResponses } from "@/infrastructure/http/schemas";
import { ProjectParamsSchema } from "@/modules/projects/schemas";
import { createRoute, OpenAPIHono } from "@hono/zod-openapi";

import {
    CreateSigningKeySchema,
    SigningKeyListQuerySchema,
    SigningKeyListSchema,
    SigningKeyParamsSchema,
    SigningKeySchema,
    UpdateSigningKeySchema,
} from "./schemas";
import { createSigningKey, listSigningKeys, updateSigningKey } from "./service";

const tags = ["SigningKeys"];
const listPath = "/{orgId}/projects/{projectId}/signing-keys";

const listRoute = createRoute({
    method: "get",
    path: listPath,
    tags,
    operationId: "listSigningKeys",
    summary: "列出项目签名公钥",
    request: {
        params: ProjectParamsSchema,
        query: SigningKeyListQuerySchema,
    },
    responses: {
        200: {
            description: "签名公钥列表",
            content: { "application/json": { schema: SigningKeyListSchema } },
        },
        ...errorResponses,
    },
});

const createRouteDefinition = createRoute({
    method: "post",
    path: listPath,
    tags,
    operationId: "createSigningKey",
    summary: "登记签名公钥",
    request: {
        params: ProjectParamsSchema,
        body: { content: { "application/json": { schema: CreateSigningKeySchema } } },
    },
    responses: {
        201: {
            description: "已登记的签名公钥",
            content: { "application/json": { schema: SigningKeySchema } },
        },
        ...errorResponses,
    },
});

const updateRoute = createRoute({
    method: "patch",
    path: `${listPath}/{keyId}`,
    tags,
    operationId: "updateSigningKey",
    summary: "退休或撤销签名公钥",
    request: {
        params: SigningKeyParamsSchema,
        body: { content: { "application/json": { schema: UpdateSigningKeySchema } } },
    },
    responses: {
        200: {
            description: "更新后的签名公钥",
            content: { "application/json": { schema: SigningKeySchema } },
        },
        ...errorResponses,
    },
});

export function createSigningKeyRoutes() {
    const app = new OpenAPIHono<AppEnv>();

    app.openapi(listRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId } = c.req.valid("param");
        const { usage } = c.req.valid("query");
        return c.json(
            { items: await listSigningKeys(session.user.id, orgId, projectId, usage) },
            200,
        );
    });

    app.openapi(createRouteDefinition, async (c) => {
        const session = c.get("session");
        const { orgId, projectId } = c.req.valid("param");
        const key = await createSigningKey(
            session.user.id,
            orgId,
            projectId,
            c.req.valid("json"),
            c.get("requestId") ?? null,
        );
        return c.json(key, 201);
    });

    app.openapi(updateRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, keyId } = c.req.valid("param");
        const body = c.req.valid("json");
        const key = await updateSigningKey(
            session.user.id,
            orgId,
            projectId,
            keyId,
            body.state,
            c.get("requestId") ?? null,
            body.usage,
        );
        return c.json(key, 200);
    });

    return app;
}
