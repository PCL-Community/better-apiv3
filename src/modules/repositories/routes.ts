import type { AppEnv } from "@/infrastructure/http/middleware";
import { errorResponses } from "@/infrastructure/http/schemas";
import { JobSchema } from "@/modules/jobs/schemas";
import { toJobDto } from "@/modules/jobs/service";
import { ProjectParamsSchema } from "@/modules/projects/schemas";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";

import {
    AddChannelRepoPackageSchema,
    ChannelRepoMembershipListSchema,
    ChannelRepoMembershipSchema,
    ChannelRepoPackageParamsSchema,
    ChannelRepoParamsSchema,
    ChannelRepoPointerListSchema,
    CreateRepoPackageSchema,
    ProjectRepoConfigListSchema,
    ProjectRepoConfigSchema,
    RepoConfigParamsSchema,
    RepoFormatSchema,
    RepoPackageListSchema,
    RepoPackageParamsSchema,
    RepoPackageSchema,
    RepoPublicationListSchema,
    RepoPublicationParamsSchema,
    RepoPublicationSchema,
    SubmitRepoSignaturesSchema,
    TriggerRepoSnapshotSchema,
    UpsertRepoConfigSchema,
} from "./schemas";
import {
    addChannelRepoPackage,
    createRepoPackage,
    getRepoPublication,
    getRepoPublicationUnsignedContent,
    listChannelRepoPackages,
    listChannelRepoPointers,
    listRepoConfigs,
    listRepoPackages,
    listRepoPublications,
    removeChannelRepoPackage,
    retireRepoPackage,
    submitRepoSignatures,
    triggerRepoSnapshotBuild,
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

const createPackageRoute = createRoute({
    method: "post",
    path: "/{orgId}/projects/{projectId}/repositories/packages",
    tags,
    operationId: "createRepoPackage",
    summary: "声明软件仓库安装包 (.deb / .rpm)",
    request: {
        params: ProjectParamsSchema,
        body: { content: { "application/json": { schema: CreateRepoPackageSchema } } },
    },
    responses: {
        201: {
            description: "已声明的软件包",
            content: { "application/json": { schema: RepoPackageSchema } },
        },
        ...errorResponses,
    },
});

const retirePackageRoute = createRoute({
    method: "post",
    path: "/{orgId}/projects/{projectId}/repositories/packages/{repoPackageId}/retire",
    tags,
    operationId: "retireRepoPackage",
    summary: "退役未使用的仓库软件包并设置保留期截止时间",
    request: { params: RepoPackageParamsSchema },
    responses: {
        200: {
            description: "已退役的软件包",
            content: { "application/json": { schema: RepoPackageSchema } },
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

const addChannelPackageRoute = createRoute({
    method: "post",
    path: "/{orgId}/projects/{projectId}/repositories/channels/{channelId}/packages",
    tags,
    operationId: "addChannelRepoPackage",
    summary: "将已验证的软件包加入频道并触发快照生成",
    request: {
        params: ChannelRepoParamsSchema,
        body: { content: { "application/json": { schema: AddChannelRepoPackageSchema } } },
    },
    responses: {
        202: {
            description: "成员关系及快照构建任务",
            content: {
                "application/json": {
                    schema: z.object({
                        membership: ChannelRepoMembershipSchema,
                        job: JobSchema,
                    }),
                },
            },
        },
        ...errorResponses,
    },
});

const removeChannelPackageRoute = createRoute({
    method: "delete",
    path: "/{orgId}/projects/{projectId}/repositories/channels/{channelId}/packages/{repoPackageId}",
    tags,
    operationId: "removeChannelRepoPackage",
    summary: "从频道移除软件包并触发重签快照构建（撤回）",
    request: { params: ChannelRepoPackageParamsSchema },
    responses: {
        202: {
            description: "快照重构建任务",
            content: { "application/json": { schema: JobSchema } },
        },
        ...errorResponses,
    },
});

const triggerSnapshotRoute = createRoute({
    method: "post",
    path: "/{orgId}/projects/{projectId}/repositories/channels/{channelId}/snapshots",
    tags,
    operationId: "triggerRepoSnapshotBuild",
    summary: "手动触发 APT/RPM 仓库快照重建或续签",
    request: {
        params: ChannelRepoParamsSchema,
        body: { content: { "application/json": { schema: TriggerRepoSnapshotSchema } } },
    },
    responses: {
        202: {
            description: "快照构建任务列表",
            content: {
                "application/json": {
                    schema: z.object({ jobs: z.array(JobSchema) }),
                },
            },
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

const getUnsignedRoute = createRoute({
    method: "get",
    path: "/{orgId}/projects/{projectId}/repositories/publications/{publicationId}/unsigned",
    tags,
    operationId: "getRepoPublicationUnsignedEntry",
    summary: "下载待签名仓库入口文件（APT Release 或 RPM repomd.xml）",
    request: { params: RepoPublicationParamsSchema },
    responses: {
        200: {
            description: "待签名原始字节",
            content: { "application/octet-stream": { schema: z.string() } },
        },
        ...errorResponses,
    },
});

const submitSignaturesRoute = createRoute({
    method: "post",
    path: "/{orgId}/projects/{projectId}/repositories/publications/{publicationId}/signatures",
    tags,
    operationId: "submitRepoSignatures",
    summary: "提交离线 OpenPGP 签名并原子切换频道仓库指针",
    request: {
        params: RepoPublicationParamsSchema,
        body: { content: { "application/json": { schema: SubmitRepoSignaturesSchema } } },
    },
    responses: {
        200: {
            description: "验证并激活后的快照出版物",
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

    app.openapi(createPackageRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId } = c.req.valid("param");
        const pkg = await createRepoPackage(
            session.user.id,
            orgId,
            projectId,
            c.req.valid("json"),
            c.get("requestId") ?? null,
        );
        return c.json(pkg, 201);
    });

    app.openapi(retirePackageRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, repoPackageId } = c.req.valid("param");
        const pkg = await retireRepoPackage(
            session.user.id,
            orgId,
            projectId,
            repoPackageId,
            c.get("requestId") ?? null,
        );
        return c.json(pkg, 200);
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

    app.openapi(addChannelPackageRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, channelId } = c.req.valid("param");
        const { repoPackageId } = c.req.valid("json");
        const result = await addChannelRepoPackage(
            session.user.id,
            orgId,
            projectId,
            channelId,
            repoPackageId,
            c.get("requestId") ?? null,
        );
        return c.json(
            {
                membership: result.membership,
                job: toJobDto(result.job),
            },
            202,
        );
    });

    app.openapi(removeChannelPackageRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, channelId, repoPackageId } = c.req.valid("param");
        const job = await removeChannelRepoPackage(
            session.user.id,
            orgId,
            projectId,
            channelId,
            repoPackageId,
            c.get("requestId") ?? null,
        );
        return c.json(toJobDto(job), 202);
    });

    app.openapi(triggerSnapshotRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, channelId } = c.req.valid("param");
        const jobs = await triggerRepoSnapshotBuild(
            session.user.id,
            orgId,
            projectId,
            channelId,
            c.req.valid("json"),
            c.get("requestId") ?? null,
        );
        return c.json({ jobs: jobs.map(toJobDto) }, 202);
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

    app.openapi(getUnsignedRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, publicationId } = c.req.valid("param");
        const content = await getRepoPublicationUnsignedContent(
            session.user.id,
            orgId,
            projectId,
            publicationId,
        );
        return new Response(new Uint8Array(content.bytes), {
            status: 200,
            headers: {
                "content-type": content.contentType,
                "x-entry-sha256": content.sha256,
                "x-repo-format": content.format,
                "x-content-type-options": "nosniff",
            },
        });
    });

    app.openapi(submitSignaturesRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, publicationId } = c.req.valid("param");
        const pub = await submitRepoSignatures(
            session.user.id,
            orgId,
            projectId,
            publicationId,
            c.req.valid("json"),
            c.get("requestId") ?? null,
        );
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
