import type { AppEnv } from "@/infrastructure/http/middleware";
import { errorResponses } from "@/infrastructure/http/schemas";
import { createRoute, OpenAPIHono } from "@hono/zod-openapi";

import {
    CreateStorageMirrorSchema,
    MirrorParamsSchema,
    ProjectParamsSchema,
    StorageMirrorListSchema,
    StorageMirrorSchema,
    UpdateStorageMirrorSchema,
} from "./schemas";
import {
    createStorageMirror,
    deleteStorageMirror,
    listStorageMirrors,
    updateStorageMirror,
} from "./service";

const tags = ["Mirrors"];

const listRoute = createRoute({
    method: "get",
    path: "/{orgId}/projects/{projectId}/mirrors",
    tags,
    operationId: "listStorageMirrors",
    summary: "列出项目镜像",
    request: { params: ProjectParamsSchema },
    responses: {
        200: {
            description: "镜像列表",
            content: { "application/json": { schema: StorageMirrorListSchema } },
        },
        ...errorResponses,
    },
});

const createRouteDefinition = createRoute({
    method: "post",
    path: "/{orgId}/projects/{projectId}/mirrors",
    tags,
    operationId: "createStorageMirror",
    summary: "创建项目镜像",
    request: {
        params: ProjectParamsSchema,
        body: { content: { "application/json": { schema: CreateStorageMirrorSchema } } },
    },
    responses: {
        201: {
            description: "已创建的镜像",
            content: { "application/json": { schema: StorageMirrorSchema } },
        },
        ...errorResponses,
    },
});

const updateRoute = createRoute({
    method: "patch",
    path: "/{orgId}/projects/{projectId}/mirrors/{mirrorId}",
    tags,
    operationId: "updateStorageMirror",
    summary: "修改项目镜像",
    request: {
        params: MirrorParamsSchema,
        body: { content: { "application/json": { schema: UpdateStorageMirrorSchema } } },
    },
    responses: {
        200: {
            description: "更新后的镜像",
            content: { "application/json": { schema: StorageMirrorSchema } },
        },
        ...errorResponses,
    },
});

const deleteRoute = createRoute({
    method: "delete",
    path: "/{orgId}/projects/{projectId}/mirrors/{mirrorId}",
    tags,
    operationId: "deleteStorageMirror",
    summary: "删除项目镜像",
    request: { params: MirrorParamsSchema },
    responses: {
        204: { description: "已删除" },
        ...errorResponses,
    },
});

export function createMirrorRoutes() {
    const app = new OpenAPIHono<AppEnv>();

    app.openapi(listRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId } = c.req.valid("param");
        const items = await listStorageMirrors(session.user.id, orgId, projectId);
        return c.json({ items }, 200);
    });

    app.openapi(createRouteDefinition, async (c) => {
        const session = c.get("session");
        const { orgId, projectId } = c.req.valid("param");
        const mirror = await createStorageMirror(
            session.user.id,
            orgId,
            projectId,
            c.req.valid("json"),
            c.get("requestId") ?? null,
        );
        return c.json(mirror, 201);
    });

    app.openapi(updateRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, mirrorId } = c.req.valid("param");
        const mirror = await updateStorageMirror(
            session.user.id,
            orgId,
            projectId,
            mirrorId,
            c.req.valid("json"),
            c.get("requestId") ?? null,
        );
        return c.json(mirror, 200);
    });

    app.openapi(deleteRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, mirrorId } = c.req.valid("param");
        await deleteStorageMirror(
            session.user.id,
            orgId,
            projectId,
            mirrorId,
            c.get("requestId") ?? null,
        );
        return c.body(null, 204);
    });

    return app;
}
