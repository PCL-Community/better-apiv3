import { ApiError } from "@/infrastructure/http/errors";
import type { AppEnv } from "@/infrastructure/http/middleware";
import { errorResponses } from "@/infrastructure/http/schemas";
import { JobSchema } from "@/modules/jobs/schemas";
import { ProjectParamsSchema } from "@/modules/projects/schemas";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";

import {
    PrepareSparklePauseSchema,
    PrepareSparkleSchema,
    SparkleArtifactMetadataSchema,
    SparkleArtifactParamsSchema,
    SparkleChannelParamsSchema,
    SparkleConfigSchema,
    SparklePointerListSchema,
    SparklePublicationListSchema,
    SparklePublicationParamsSchema,
    SparklePublicationSchema,
    SubmitSparkleSignaturesSchema,
    UpsertSparkleArtifactMetadataSchema,
    UpsertSparkleConfigSchema,
} from "./schemas";
import {
    activateSparklePublication,
    createSparklePausePreparation,
    createSparklePreparation,
    getSparkleArtifactMetadata,
    getSparkleConfig,
    getSparklePublication,
    getSparklePublicationContent,
    listSparkleChannelPointers,
    listSparklePublications,
    renewSparklePublication,
    submitSparkleSignatures,
    upsertSparkleArtifactMetadata,
    upsertSparkleConfig,
} from "./service";

const tags = ["Sparkle"];
const sparkleBase = "/{orgId}/projects/{projectId}/sparkle";

const getConfigRoute = createRoute({
    method: "get",
    path: `${sparkleBase}/config`,
    tags,
    operationId: "getSparkleConfig",
    summary: "获取项目 Sparkle 配置",
    request: { params: ProjectParamsSchema },
    responses: {
        200: {
            description: "Sparkle 配置",
            content: {
                "application/json": {
                    schema: z.object({ config: SparkleConfigSchema.nullable() }),
                },
            },
        },
        ...errorResponses,
    },
});

const upsertConfigRoute = createRoute({
    method: "put",
    path: `${sparkleBase}/config`,
    tags,
    operationId: "upsertSparkleConfig",
    summary: "更新项目 Sparkle 配置",
    request: {
        params: ProjectParamsSchema,
        body: { content: { "application/json": { schema: UpsertSparkleConfigSchema } } },
    },
    responses: {
        200: {
            description: "已更新的 Sparkle 配置",
            content: { "application/json": { schema: SparkleConfigSchema } },
        },
        ...errorResponses,
    },
});

const getArtifactMetaRoute = createRoute({
    method: "get",
    path: `${sparkleBase}/artifacts/{artifactId}/metadata`,
    tags,
    operationId: "getSparkleArtifactMetadata",
    summary: "获取 macOS 产物 Sparkle 元数据",
    request: { params: SparkleArtifactParamsSchema },
    responses: {
        200: {
            description: "Sparkle 产物元数据",
            content: {
                "application/json": {
                    schema: z.object({ metadata: SparkleArtifactMetadataSchema.nullable() }),
                },
            },
        },
        ...errorResponses,
    },
});

const upsertArtifactMetaRoute = createRoute({
    method: "put",
    path: `${sparkleBase}/artifacts/{artifactId}/metadata`,
    tags,
    operationId: "upsertSparkleArtifactMetadata",
    summary: "设置 macOS 产物 Sparkle 元数据",
    request: {
        params: SparkleArtifactParamsSchema,
        body: { content: { "application/json": { schema: UpsertSparkleArtifactMetadataSchema } } },
    },
    responses: {
        200: {
            description: "已保存的 Sparkle 产物元数据",
            content: { "application/json": { schema: SparkleArtifactMetadataSchema } },
        },
        ...errorResponses,
    },
});

const prepareSparkleRoute = createRoute({
    method: "post",
    path: `${sparkleBase}/preparations`,
    tags,
    operationId: "createSparklePreparation",
    summary: "触发生成 Sparkle Appcast XML 任务",
    request: {
        params: ProjectParamsSchema,
        body: { content: { "application/json": { schema: PrepareSparkleSchema } } },
    },
    responses: {
        202: {
            description: "已入队的 Sparkle 生成任务",
            content: { "application/json": { schema: z.object({ items: z.array(JobSchema) }) } },
        },
        ...errorResponses,
    },
});

const prepareSparklePauseRoute = createRoute({
    method: "post",
    path: `${sparkleBase}/channels/{channelId}/pause-preparations`,
    tags,
    operationId: "createSparklePausePreparation",
    summary: "触发生成 Sparkle 暂停 Feed 任务",
    request: {
        params: SparkleChannelParamsSchema,
        body: { content: { "application/json": { schema: PrepareSparklePauseSchema } } },
    },
    responses: {
        202: {
            description: "已入队的 Sparkle 暂停生成任务",
            content: { "application/json": { schema: z.object({ items: z.array(JobSchema) }) } },
        },
        ...errorResponses,
    },
});

const listPublicationsRoute = createRoute({
    method: "get",
    path: `${sparkleBase}/publications`,
    tags,
    operationId: "listSparklePublications",
    summary: "列出 Sparkle 发布记录",
    request: {
        params: ProjectParamsSchema,
        query: z.object({ channelId: z.uuid().optional() }),
    },
    responses: {
        200: {
            description: "Sparkle 发布记录列表",
            content: { "application/json": { schema: SparklePublicationListSchema } },
        },
        ...errorResponses,
    },
});

const getPublicationRoute = createRoute({
    method: "get",
    path: `${sparkleBase}/publications/{publicationId}`,
    tags,
    operationId: "getSparklePublication",
    summary: "获取单条 Sparkle 发布记录",
    request: { params: SparklePublicationParamsSchema },
    responses: {
        200: {
            description: "Sparkle 发布记录",
            content: { "application/json": { schema: SparklePublicationSchema } },
        },
        ...errorResponses,
    },
});

const getPublicationContentRoute = createRoute({
    method: "get",
    path: `${sparkleBase}/publications/{publicationId}/content`,
    tags,
    operationId: "getSparklePublicationContent",
    summary: "下载待签 Sparkle Appcast XML 原始字节",
    request: { params: SparklePublicationParamsSchema },
    responses: {
        200: {
            description: "Appcast XML 原始字节",
            content: { "application/xml": { schema: z.string() } },
        },
        ...errorResponses,
    },
});

const submitSignaturesRoute = createRoute({
    method: "post",
    path: `${sparkleBase}/publications/{publicationId}/signatures`,
    tags,
    operationId: "submitSparkleSignatures",
    summary: "提交 Sparkle Appcast XML 双签名（ML-DSA-87 + RSA-4096）",
    request: {
        params: SparklePublicationParamsSchema,
        body: { content: { "application/json": { schema: SubmitSparkleSignaturesSchema } } },
    },
    responses: {
        200: {
            description: "验签后的 Sparkle 发布记录",
            content: { "application/json": { schema: SparklePublicationSchema } },
        },
        ...errorResponses,
    },
});

const activatePublicationRoute = createRoute({
    method: "post",
    path: `${sparkleBase}/publications/{publicationId}/activate`,
    tags,
    operationId: "activateSparklePublication",
    summary: "原子切换频道 Sparkle 指针",
    request: { params: SparklePublicationParamsSchema },
    responses: {
        200: {
            description: "已激活的 Sparkle 发布记录",
            content: { "application/json": { schema: SparklePublicationSchema } },
        },
        ...errorResponses,
    },
});

const renewPublicationRoute = createRoute({
    method: "post",
    path: `${sparkleBase}/publications/{publicationId}/renewals`,
    tags,
    operationId: "renewSparklePublication",
    summary: "创建 Sparkle Appcast 续签候选",
    request: { params: SparklePublicationParamsSchema },
    responses: {
        201: {
            description: "待签 Sparkle 续签候选",
            content: { "application/json": { schema: SparklePublicationSchema } },
        },
        ...errorResponses,
    },
});

const listPointersRoute = createRoute({
    method: "get",
    path: `${sparkleBase}/channels/{channelId}/pointers`,
    tags,
    operationId: "listSparkleChannelPointers",
    summary: "查看频道当前激活的 Sparkle 指针",
    request: { params: SparkleChannelParamsSchema },
    responses: {
        200: {
            description: "Sparkle 指针列表",
            content: { "application/json": { schema: SparklePointerListSchema } },
        },
        ...errorResponses,
    },
});

export function createSparkleRoutes() {
    const app = new OpenAPIHono<AppEnv>();

    app.openapi(getConfigRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId } = c.req.valid("param");
        return c.json(
            { config: await getSparkleConfig(session.user.id, orgId, projectId) },
            200,
        );
    });

    app.openapi(upsertConfigRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId } = c.req.valid("param");
        return c.json(
            await upsertSparkleConfig(
                session.user.id,
                orgId,
                projectId,
                c.req.valid("json"),
                c.get("requestId") ?? null,
            ),
            200,
        );
    });

    app.openapi(getArtifactMetaRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, artifactId } = c.req.valid("param");
        return c.json(
            {
                metadata: await getSparkleArtifactMetadata(
                    session.user.id,
                    orgId,
                    projectId,
                    artifactId,
                ),
            },
            200,
        );
    });

    app.openapi(upsertArtifactMetaRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, artifactId } = c.req.valid("param");
        return c.json(
            await upsertSparkleArtifactMetadata(
                session.user.id,
                orgId,
                projectId,
                artifactId,
                c.req.valid("json"),
                c.get("requestId") ?? null,
            ),
            200,
        );
    });

    app.openapi(prepareSparkleRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId } = c.req.valid("param");
        return c.json(
            await createSparklePreparation(
                session.user.id,
                orgId,
                projectId,
                c.req.valid("json"),
                c.get("requestId") ?? null,
            ),
            202,
        );
    });

    app.openapi(prepareSparklePauseRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, channelId } = c.req.valid("param");
        return c.json(
            await createSparklePausePreparation(
                session.user.id,
                orgId,
                projectId,
                channelId,
                c.req.valid("json"),
                c.get("requestId") ?? null,
            ),
            202,
        );
    });

    app.openapi(listPublicationsRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId } = c.req.valid("param");
        const { channelId } = c.req.valid("query");
        return c.json(
            {
                items: await listSparklePublications(
                    session.user.id,
                    orgId,
                    projectId,
                    channelId,
                ),
            },
            200,
        );
    });

    app.openapi(getPublicationRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, publicationId } = c.req.valid("param");
        return c.json(
            await getSparklePublication(session.user.id, orgId, projectId, publicationId),
            200,
        );
    });

    app.openapi(
        getPublicationContentRoute,
        (
            async (c: {
                get: (key: "session") => { user: { id: string } };
                req: { param: () => Record<string, string> };
                body: (
                    data: Uint8Array<ArrayBuffer>,
                    status: number,
                    headers: Record<string, string>,
                ) => Response;
            }) => {
                const session = c.get("session");
                const params = c.req.param();
                const orgId = params.orgId!;
                const projectId = params.projectId!;
                const publicationId = params.publicationId!;
                if (!orgId || !projectId || !publicationId) {
                    throw ApiError.badRequest("VALIDATION_ERROR", "路径参数无效");
                }
                const content = await getSparklePublicationContent(
                    session.user.id,
                    orgId,
                    projectId,
                    publicationId,
                );
                return c.body(content.bytes as Uint8Array<ArrayBuffer>, 200, {
                    "content-type": content.contentType,
                    "x-manifest-sha256": content.sha256,
                    "cache-control": "no-store",
                });
            }
        ) as never,
    );

    app.openapi(submitSignaturesRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, publicationId } = c.req.valid("param");
        return c.json(
            await submitSparkleSignatures(
                session.user.id,
                orgId,
                projectId,
                publicationId,
                c.req.valid("json").signatures,
                c.get("requestId") ?? null,
            ),
            200,
        );
    });

    app.openapi(activatePublicationRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, publicationId } = c.req.valid("param");
        return c.json(
            await activateSparklePublication(
                session.user.id,
                orgId,
                projectId,
                publicationId,
                c.get("requestId") ?? null,
            ),
            200,
        );
    });

    app.openapi(renewPublicationRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, publicationId } = c.req.valid("param");
        return c.json(
            await renewSparklePublication(
                session.user.id,
                orgId,
                projectId,
                publicationId,
                c.get("requestId") ?? null,
            ),
            201,
        );
    });

    app.openapi(listPointersRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, channelId } = c.req.valid("param");
        return c.json(
            {
                items: await listSparkleChannelPointers(
                    session.user.id,
                    orgId,
                    projectId,
                    channelId,
                ),
            },
            200,
        );
    });

    return app;
}
