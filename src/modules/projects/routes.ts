import type { AppEnv } from "@/infrastructure/http/middleware";
import { errorResponses } from "@/infrastructure/http/schemas";
import { createRoute, OpenAPIHono } from "@hono/zod-openapi";

import {
    ChannelListSchema,
    ChannelParamsSchema,
    ChannelSchema,
    CreateChannelSchema,
    CreateProjectSchema,
    CreateTargetSchema,
    OrganizationParamsSchema,
    ProjectListSchema,
    ProjectParamsSchema,
    ProjectSchema,
    TargetListSchema,
    TargetParamsSchema,
    TargetSchema,
    UpdateChannelSchema,
    UpdateProjectSchema,
    UpdateTargetSchema,
} from "./schemas";
import {
    createProject,
    createProjectChannel,
    createProjectTarget,
    deleteProjectChannel,
    deleteProjectTarget,
    getOrganizationProject,
    listOrganizationProjects,
    listProjectChannels,
    listProjectTargets,
    updateProject,
    updateProjectChannel,
    updateProjectTarget,
} from "./service";

const projectTags = ["Projects"];
const targetTags = ["Targets"];
const channelTags = ["Channels"];

const listProjectsRoute = createRoute({
    method: "get",
    path: "/{orgId}/projects",
    tags: projectTags,
    operationId: "listOrganizationProjects",
    summary: "列出组织下的项目",
    request: { params: OrganizationParamsSchema },
    responses: {
        200: {
            description: "项目列表",
            content: { "application/json": { schema: ProjectListSchema } },
        },
        ...errorResponses,
    },
});

const createProjectRoute = createRoute({
    method: "post",
    path: "/{orgId}/projects",
    tags: projectTags,
    operationId: "createOrganizationProject",
    summary: "创建项目",
    request: {
        params: OrganizationParamsSchema,
        body: { content: { "application/json": { schema: CreateProjectSchema } } },
    },
    responses: {
        201: {
            description: "已创建的项目",
            content: { "application/json": { schema: ProjectSchema } },
        },
        ...errorResponses,
    },
});

const getProjectRoute = createRoute({
    method: "get",
    path: "/{orgId}/projects/{projectId}",
    tags: projectTags,
    operationId: "getOrganizationProject",
    summary: "获取项目详情",
    request: { params: ProjectParamsSchema },
    responses: {
        200: {
            description: "项目详情",
            content: { "application/json": { schema: ProjectSchema } },
        },
        ...errorResponses,
    },
});

const updateProjectRoute = createRoute({
    method: "patch",
    path: "/{orgId}/projects/{projectId}",
    tags: projectTags,
    operationId: "updateOrganizationProject",
    summary: "修改项目设置",
    request: {
        params: ProjectParamsSchema,
        body: { content: { "application/json": { schema: UpdateProjectSchema } } },
    },
    responses: {
        200: {
            description: "更新后的项目",
            content: { "application/json": { schema: ProjectSchema } },
        },
        ...errorResponses,
    },
});

const listTargetsRoute = createRoute({
    method: "get",
    path: "/{orgId}/projects/{projectId}/targets",
    tags: targetTags,
    operationId: "listProjectTargets",
    summary: "列出项目目标",
    request: { params: ProjectParamsSchema },
    responses: {
        200: {
            description: "目标列表",
            content: { "application/json": { schema: TargetListSchema } },
        },
        ...errorResponses,
    },
});

const createTargetRoute = createRoute({
    method: "post",
    path: "/{orgId}/projects/{projectId}/targets",
    tags: targetTags,
    operationId: "createProjectTarget",
    summary: "创建项目目标",
    request: {
        params: ProjectParamsSchema,
        body: { content: { "application/json": { schema: CreateTargetSchema } } },
    },
    responses: {
        201: {
            description: "已创建的目标",
            content: { "application/json": { schema: TargetSchema } },
        },
        ...errorResponses,
    },
});

const updateTargetRoute = createRoute({
    method: "patch",
    path: "/{orgId}/projects/{projectId}/targets/{targetId}",
    tags: targetTags,
    operationId: "updateProjectTarget",
    summary: "修改项目目标",
    request: {
        params: TargetParamsSchema,
        body: { content: { "application/json": { schema: UpdateTargetSchema } } },
    },
    responses: {
        200: {
            description: "更新后的目标",
            content: { "application/json": { schema: TargetSchema } },
        },
        ...errorResponses,
    },
});

const deleteTargetRoute = createRoute({
    method: "delete",
    path: "/{orgId}/projects/{projectId}/targets/{targetId}",
    tags: targetTags,
    operationId: "deleteProjectTarget",
    summary: "删除项目目标",
    request: { params: TargetParamsSchema },
    responses: {
        204: { description: "已删除" },
        ...errorResponses,
    },
});

const listChannelsRoute = createRoute({
    method: "get",
    path: "/{orgId}/projects/{projectId}/channels",
    tags: channelTags,
    operationId: "listProjectChannels",
    summary: "列出项目频道",
    request: { params: ProjectParamsSchema },
    responses: {
        200: {
            description: "频道列表",
            content: { "application/json": { schema: ChannelListSchema } },
        },
        ...errorResponses,
    },
});

const createChannelRoute = createRoute({
    method: "post",
    path: "/{orgId}/projects/{projectId}/channels",
    tags: channelTags,
    operationId: "createProjectChannel",
    summary: "创建项目频道",
    request: {
        params: ProjectParamsSchema,
        body: { content: { "application/json": { schema: CreateChannelSchema } } },
    },
    responses: {
        201: {
            description: "已创建的频道",
            content: { "application/json": { schema: ChannelSchema } },
        },
        ...errorResponses,
    },
});

const updateChannelRoute = createRoute({
    method: "patch",
    path: "/{orgId}/projects/{projectId}/channels/{channelId}",
    tags: channelTags,
    operationId: "updateProjectChannel",
    summary: "修改项目频道",
    request: {
        params: ChannelParamsSchema,
        body: { content: { "application/json": { schema: UpdateChannelSchema } } },
    },
    responses: {
        200: {
            description: "更新后的频道",
            content: { "application/json": { schema: ChannelSchema } },
        },
        ...errorResponses,
    },
});

const deleteChannelRoute = createRoute({
    method: "delete",
    path: "/{orgId}/projects/{projectId}/channels/{channelId}",
    tags: channelTags,
    operationId: "deleteProjectChannel",
    summary: "删除项目频道",
    request: { params: ChannelParamsSchema },
    responses: {
        204: { description: "已删除" },
        ...errorResponses,
    },
});

export function createProjectRoutes() {
    const app = new OpenAPIHono<AppEnv>();

    app.openapi(listProjectsRoute, async (c) => {
        const session = c.get("session");
        const { orgId } = c.req.valid("param");
        const items = await listOrganizationProjects(session.user.id, orgId);
        return c.json({ items, nextCursor: null }, 200);
    });

    app.openapi(createProjectRoute, async (c) => {
        const session = c.get("session");
        const { orgId } = c.req.valid("param");
        const project = await createProject(
            session.user.id,
            orgId,
            c.req.valid("json"),
            c.get("requestId") ?? null,
        );
        return c.json(project, 201);
    });

    app.openapi(getProjectRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId } = c.req.valid("param");
        const project = await getOrganizationProject(session.user.id, orgId, projectId);
        return c.json(project, 200);
    });

    app.openapi(updateProjectRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId } = c.req.valid("param");
        const project = await updateProject(
            session.user.id,
            orgId,
            projectId,
            c.req.valid("json"),
            c.get("requestId") ?? null,
        );
        return c.json(project, 200);
    });

    app.openapi(listTargetsRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId } = c.req.valid("param");
        const items = await listProjectTargets(session.user.id, orgId, projectId);
        return c.json({ items }, 200);
    });

    app.openapi(createTargetRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId } = c.req.valid("param");
        const target = await createProjectTarget(
            session.user.id,
            orgId,
            projectId,
            c.req.valid("json"),
            c.get("requestId") ?? null,
        );
        return c.json(target, 201);
    });

    app.openapi(updateTargetRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, targetId } = c.req.valid("param");
        const target = await updateProjectTarget(
            session.user.id,
            orgId,
            projectId,
            targetId,
            c.req.valid("json"),
            c.get("requestId") ?? null,
        );
        return c.json(target, 200);
    });

    app.openapi(deleteTargetRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, targetId } = c.req.valid("param");
        await deleteProjectTarget(
            session.user.id,
            orgId,
            projectId,
            targetId,
            c.get("requestId") ?? null,
        );
        return c.body(null, 204);
    });

    app.openapi(listChannelsRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId } = c.req.valid("param");
        const items = await listProjectChannels(session.user.id, orgId, projectId);
        return c.json({ items }, 200);
    });

    app.openapi(createChannelRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId } = c.req.valid("param");
        const channel = await createProjectChannel(
            session.user.id,
            orgId,
            projectId,
            c.req.valid("json"),
            c.get("requestId") ?? null,
        );
        return c.json(channel, 201);
    });

    app.openapi(updateChannelRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, channelId } = c.req.valid("param");
        const channel = await updateProjectChannel(
            session.user.id,
            orgId,
            projectId,
            channelId,
            c.req.valid("json"),
            c.get("requestId") ?? null,
        );
        return c.json(channel, 200);
    });

    app.openapi(deleteChannelRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, channelId } = c.req.valid("param");
        await deleteProjectChannel(
            session.user.id,
            orgId,
            projectId,
            channelId,
            c.get("requestId") ?? null,
        );
        return c.body(null, 204);
    });

    return app;
}
