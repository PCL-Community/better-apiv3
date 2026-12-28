import type { AppEnv } from "@/infrastructure/http/middleware";
import { errorResponses } from "@/infrastructure/http/schemas";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";

import {
    CreateStorageMirrorSchema,
    httpsUrlSchema,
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
    probeHttpMirror,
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

    app.openapi(
        createRoute({
            method: "post",
            path: "/{orgId}/projects/{projectId}/mirrors/probe",
            tags,
            operationId: "probeHttpMirror",
            summary: "测试 HTTPS 镜像地址",
            request: {
                params: ProjectParamsSchema,
                body: {
                    content: { "application/json": { schema: z.object({ url: httpsUrlSchema }) } },
                },
            },
            responses: {
                200: {
                    description: "镜像响应状态",
                    content: {
                        "application/json": { schema: z.object({ status: z.number() }) },
                    },
                },
                ...errorResponses,
            },
        }),
        async (c) => {
            const { orgId, projectId } = c.req.valid("param");
            const status = await probeHttpMirror(
                c.get("session").user.id,
                orgId,
                projectId,
                c.req.valid("json").url,
            );
            return c.json({ status }, 200);
        },
    );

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
