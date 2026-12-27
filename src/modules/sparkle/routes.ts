import { ApiError } from "@/infrastructure/http/errors";
import type { AppEnv } from "@/infrastructure/http/middleware";
import { errorResponses } from "@/infrastructure/http/schemas";
import { ProjectParamsSchema } from "@/modules/projects/schemas";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";

import {
    SparkleArtifactMetadataSchema,
    SparkleArtifactParamsSchema,
    SparkleChannelParamsSchema,
    SparkleConfigSchema,
    SparklePointerListSchema,
    SparklePublicationListSchema,
    SparklePublicationParamsSchema,
    SparklePublicationSchema,
    UpsertSparkleConfigSchema,
} from "./schemas";
import {
    getSparkleArtifactMetadata,
    getSparkleConfig,
    getSparklePublication,
    getSparklePublicationContent,
    listSparkleChannelPointers,
    listSparklePublications,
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
    summary: "下载 Sparkle Appcast XML 原始字节",
    request: { params: SparklePublicationParamsSchema },
    responses: {
        200: {
            description: "Appcast XML 原始字节",
            content: { "application/xml": { schema: z.string() } },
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
