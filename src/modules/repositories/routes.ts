import type { AppEnv } from "@/infrastructure/http/middleware";
import { errorResponses } from "@/infrastructure/http/schemas";
import { ProjectParamsSchema } from "@/modules/projects/schemas";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";

import {
    ChannelRepoMembershipListSchema,
    ChannelRepoParamsSchema,
    ChannelRepoPointerListSchema,
    ProjectRepoConfigListSchema,
    ProjectRepoConfigSchema,
    RepoConfigParamsSchema,
    RepoFormatSchema,
    RepoPackageListSchema,
    RepoPublicationListSchema,
    RepoPublicationParamsSchema,
    RepoPublicationSchema,
    UpsertRepoConfigSchema,
} from "./schemas";
import {
    getRepoPublication,
    listChannelRepoPackages,
    listChannelRepoPointers,
    listRepoConfigs,
    listRepoPackages,
    listRepoPublications,
    upsertRepoConfig,
} from "./service";

const tags = ["Repositories"];

const listConfigsRoute = createRoute({
    method: "get",
    path: "/{orgId}/projects/{projectId}/repositories/configs",
    tags,
    operationId: "listRepoConfigs",
    summary: "获取项目 APT/RPM 软件仓库配置",
    request: { params: ProjectParamsSchema },
    responses: {
        200: {
            description: "仓库配置列表",
            content: { "application/json": { schema: ProjectRepoConfigListSchema } },
        },
        ...errorResponses,
    },
});

const upsertConfigRoute = createRoute({
    method: "put",
    path: "/{orgId}/projects/{projectId}/repositories/configs/{format}",
    tags,
    operationId: "upsertRepoConfig",
    summary: "创建或更新项目 APT/RPM 仓库配置",
    request: {
        params: RepoConfigParamsSchema,
        body: { content: { "application/json": { schema: UpsertRepoConfigSchema } } },
    },
    responses: {
        200: {
            description: "仓库配置",
            content: { "application/json": { schema: ProjectRepoConfigSchema } },
        },
        ...errorResponses,
    },
});

const listPackagesRoute = createRoute({
    method: "get",
    path: "/{orgId}/projects/{projectId}/repositories/packages",
    tags,
    operationId: "listRepoPackages",
    summary: "列出项目软件仓库安装包 (.deb / .rpm)",
    request: {
        params: ProjectParamsSchema,
        query: z.object({ format: RepoFormatSchema.optional() }),
    },
    responses: {
        200: {
            description: "软件包列表",
            content: { "application/json": { schema: RepoPackageListSchema } },
        },
        ...errorResponses,
    },
});

const listChannelPackagesRoute = createRoute({
    method: "get",
    path: "/{orgId}/projects/{projectId}/repositories/channels/{channelId}/packages",
    tags,
    operationId: "listChannelRepoPackages",
    summary: "列出频道关联的软件仓库安装包",
    request: {
        params: ChannelRepoParamsSchema,
        query: z.object({ format: RepoFormatSchema.optional() }),
    },
    responses: {
        200: {
            description: "频道软件包成员列表",
            content: { "application/json": { schema: ChannelRepoMembershipListSchema } },
        },
        ...errorResponses,
    },
});

const listPublicationsRoute = createRoute({
    method: "get",
    path: "/{orgId}/projects/{projectId}/repositories/publications",
    tags,
    operationId: "listRepoPublications",
    summary: "列出软件仓库快照出版物",
    request: {
        params: ProjectParamsSchema,
        query: z.object({
            format: RepoFormatSchema.optional(),
            channelId: z.uuid().optional(),
        }),
    },
    responses: {
        200: {
            description: "快照出版物列表",
            content: { "application/json": { schema: RepoPublicationListSchema } },
        },
        ...errorResponses,
    },
});

const getPublicationRoute = createRoute({
    method: "get",
    path: "/{orgId}/projects/{projectId}/repositories/publications/{publicationId}",
    tags,
    operationId: "getRepoPublication",
    summary: "获取软件仓库快照出版物详情",
    request: { params: RepoPublicationParamsSchema },
    responses: {
        200: {
            description: "快照出版物详情",
            content: { "application/json": { schema: RepoPublicationSchema } },
        },
        ...errorResponses,
    },
});

const listChannelPointersRoute = createRoute({
    method: "get",
    path: "/{orgId}/projects/{projectId}/repositories/channels/{channelId}/pointers",
    tags,
    operationId: "listChannelRepoPointers",
    summary: "查看频道当前激活的 APT/RPM 快照指针",
    request: { params: ChannelRepoParamsSchema },
    responses: {
        200: {
            description: "指针列表",
            content: { "application/json": { schema: ChannelRepoPointerListSchema } },
        },
        ...errorResponses,
    },
});

export function createRepositoryRoutes() {
    const app = new OpenAPIHono<AppEnv>();

    app.openapi(listConfigsRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId } = c.req.valid("param");
        const items = await listRepoConfigs(session.user.id, orgId, projectId);
        return c.json({ items }, 200);
    });

    app.openapi(upsertConfigRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, format } = c.req.valid("param");
        const config = await upsertRepoConfig(
            session.user.id,
            orgId,
            projectId,
            format,
            c.req.valid("json"),
            c.get("requestId") ?? null,
        );
        return c.json(config, 200);
    });

    app.openapi(listPackagesRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId } = c.req.valid("param");
        const { format } = c.req.valid("query");
        const items = await listRepoPackages(session.user.id, orgId, projectId, format);
        return c.json({ items }, 200);
    });

    app.openapi(listChannelPackagesRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, channelId } = c.req.valid("param");
        const { format } = c.req.valid("query");
        const items = await listChannelRepoPackages(
            session.user.id,
            orgId,
            projectId,
            channelId,
            format,
        );
        return c.json({ items }, 200);
    });

    app.openapi(listPublicationsRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId } = c.req.valid("param");
        const { format, channelId } = c.req.valid("query");
        const items = await listRepoPublications(session.user.id, orgId, projectId, {
            format,
            channelId,
        });
        return c.json({ items }, 200);
    });

    app.openapi(getPublicationRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, publicationId } = c.req.valid("param");
        const pub = await getRepoPublication(session.user.id, orgId, projectId, publicationId);
        return c.json(pub, 200);
    });

    app.openapi(listChannelPointersRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, channelId } = c.req.valid("param");
        const items = await listChannelRepoPointers(
            session.user.id,
            orgId,
            projectId,
            channelId,
        );
        return c.json({ items }, 200);
    });

    return app;
}
