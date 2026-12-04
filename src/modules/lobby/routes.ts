import type { AppEnv } from "@/infrastructure/http/middleware";
import { errorResponses } from "@/infrastructure/http/schemas";
import { createRoute, OpenAPIHono } from "@hono/zod-openapi";

import {
    CreateCredentialSchema,
    CreateLobbyServiceSchema,
    CredentialCreatedSchema,
    CredentialListSchema,
    CredentialParamsSchema,
    LobbyParamsSchema,
    LobbyServiceListSchema,
    LobbyServiceParamsSchema,
    LobbyServiceSchema,
    UpdateLobbyServiceSchema,
} from "./schemas";
import {
    createLobbyCredential,
    createLobbyService,
    deleteLobbyService,
    listLobbyCredentials,
    listLobbyServices,
    revokeLobbyCredential,
    updateLobbyService,
} from "./service";

const tags = ["Lobby"];

const listRoute = createRoute({
    method: "get",
    path: "/{orgId}/projects/{projectId}/lobby",
    tags,
    operationId: "getProjectLobby",
    summary: "获取项目大厅配置",
    request: { params: LobbyParamsSchema },
    responses: {
        200: {
            description: "大厅服务列表",
            content: { "application/json": { schema: LobbyServiceListSchema } },
        },
        ...errorResponses,
    },
});

const listServicesRoute = createRoute({
    method: "get",
    path: "/{orgId}/projects/{projectId}/lobby/services",
    tags,
    operationId: "listLobbyServices",
    summary: "列出大厅服务",
    request: { params: LobbyParamsSchema },
    responses: {
        200: {
            description: "大厅服务列表",
            content: { "application/json": { schema: LobbyServiceListSchema } },
        },
        ...errorResponses,
    },
});

const createServiceRoute = createRoute({
    method: "post",
    path: "/{orgId}/projects/{projectId}/lobby/services",
    tags,
    operationId: "createLobbyService",
    summary: "创建大厅服务",
    request: {
        params: LobbyParamsSchema,
        body: { content: { "application/json": { schema: CreateLobbyServiceSchema } } },
    },
    responses: {
        201: {
            description: "已创建的大厅服务",
            content: { "application/json": { schema: LobbyServiceSchema } },
        },
        ...errorResponses,
    },
});

const updateServiceRoute = createRoute({
    method: "patch",
    path: "/{orgId}/projects/{projectId}/lobby/services/{serviceId}",
    tags,
    operationId: "updateLobbyService",
    summary: "修改大厅服务",
    request: {
        params: LobbyServiceParamsSchema,
        body: { content: { "application/json": { schema: UpdateLobbyServiceSchema } } },
    },
    responses: {
        200: {
            description: "更新后的大厅服务",
            content: { "application/json": { schema: LobbyServiceSchema } },
        },
        ...errorResponses,
    },
});

const deleteServiceRoute = createRoute({
    method: "delete",
    path: "/{orgId}/projects/{projectId}/lobby/services/{serviceId}",
    tags,
    operationId: "deleteLobbyService",
    summary: "删除大厅服务",
    request: { params: LobbyServiceParamsSchema },
    responses: {
        204: { description: "已删除" },
        ...errorResponses,
    },
});

const listCredentialsRoute = createRoute({
    method: "get",
    path: "/{orgId}/projects/{projectId}/lobby/services/{serviceId}/credentials",
    tags,
    operationId: "listLobbyCredentials",
    summary: "列出大厅服务凭证",
    request: { params: LobbyServiceParamsSchema },
    responses: {
        200: {
            description: "凭证列表",
            content: { "application/json": { schema: CredentialListSchema } },
        },
        ...errorResponses,
    },
});

const createCredentialRoute = createRoute({
    method: "post",
    path: "/{orgId}/projects/{projectId}/lobby/services/{serviceId}/credentials",
    tags,
    operationId: "createLobbyCredential",
    summary: "创建大厅服务凭证",
    request: {
        params: LobbyServiceParamsSchema,
        body: { content: { "application/json": { schema: CreateCredentialSchema } } },
    },
    responses: {
        201: {
            description: "已创建的凭证，token 只返回一次",
            content: { "application/json": { schema: CredentialCreatedSchema } },
        },
        ...errorResponses,
    },
});

const revokeCredentialRoute = createRoute({
    method: "delete",
    path: "/{orgId}/projects/{projectId}/lobby/services/{serviceId}/credentials/{credentialId}",
    tags,
    operationId: "revokeLobbyCredential",
    summary: "撤销大厅服务凭证",
    request: { params: CredentialParamsSchema },
    responses: {
        204: { description: "已撤销" },
        ...errorResponses,
    },
});

export function createLobbyRoutes() {
    const app = new OpenAPIHono<AppEnv>();

    app.openapi(listRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId } = c.req.valid("param");
        const items = await listLobbyServices(session.user.id, orgId, projectId);
        return c.json({ items }, 200);
    });

    app.openapi(listServicesRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId } = c.req.valid("param");
        const items = await listLobbyServices(session.user.id, orgId, projectId);
        return c.json({ items }, 200);
    });

    app.openapi(createServiceRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId } = c.req.valid("param");
        const service = await createLobbyService(
            session.user.id,
            orgId,
            projectId,
            c.req.valid("json"),
            c.get("requestId") ?? null,
        );
        return c.json(service, 201);
    });

    app.openapi(updateServiceRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, serviceId } = c.req.valid("param");
        const service = await updateLobbyService(
            session.user.id,
            orgId,
            projectId,
            serviceId,
            c.req.valid("json"),
            c.get("requestId") ?? null,
        );
        return c.json(service, 200);
    });

    app.openapi(deleteServiceRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, serviceId } = c.req.valid("param");
        await deleteLobbyService(
            session.user.id,
            orgId,
            projectId,
            serviceId,
            c.get("requestId") ?? null,
        );
        return c.body(null, 204);
    });

    app.openapi(listCredentialsRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, serviceId } = c.req.valid("param");
        const items = await listLobbyCredentials(session.user.id, orgId, projectId, serviceId);
        return c.json({ items }, 200);
    });

    app.openapi(createCredentialRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, serviceId } = c.req.valid("param");
        const credential = await createLobbyCredential(
            session.user.id,
            orgId,
            projectId,
            serviceId,
            c.req.valid("json"),
            c.get("requestId") ?? null,
        );
        return c.json(credential, 201);
    });

    app.openapi(revokeCredentialRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, serviceId, credentialId } = c.req.valid("param");
        await revokeLobbyCredential(
            session.user.id,
            orgId,
            projectId,
            serviceId,
            credentialId,
            c.get("requestId") ?? null,
        );
        return c.body(null, 204);
    });

    return app;
}
