import type { AppEnv } from "@/infrastructure/http/middleware";
import { errorResponses } from "@/infrastructure/http/schemas";
import { ReleaseParamsSchema } from "@/modules/releases/schemas";
import { createRoute, OpenAPIHono } from "@hono/zod-openapi";

import {
    ChannelDeploymentParamsSchema,
    CreateDeploymentSchema,
    CreateManifestImportSchema,
    CreatePreparationSchema,
    DeploymentListSchema,
    DeploymentParamsSchema,
    DeploymentSchema,
    ManifestImportListSchema,
    ManifestImportParamsSchema,
    ManifestImportSchema,
    PreparationListSchema,
    PreparationParamsSchema,
    PreparationSchema,
    PublicationListSchema,
    PublicationParamsSchema,
    PublicationSchema,
    ReleaseNoteListSchema,
    ReleaseNoteParamsSchema,
    ReleaseNoteSchema,
    SubmitSignaturesSchema,
    UpsertReleaseNoteSchema,
    WithdrawDeploymentSchema,
} from "./schemas";
import {
    createManifestImport,
    createPausePreparation,
    createReleasePreparation,
    deleteReleaseNote,
    deployRelease,
    getManifestPublication,
    getPublicationContent,
    getReleasePreparation,
    listChannelDeployments,
    listManifestImports,
    listPreparationPublications,
    listReleaseNotes,
    listReleasePreparations,
    renewManifestPublication,
    submitManifestSignatures,
    upsertReleaseNote,
    withdrawDeployment,
} from "./service";

const tags = ["Publishing"];
const releasePath = "/{orgId}/projects/{projectId}/releases/{releaseId}";

const createPreparationRoute = createRoute({
    method: "post",
    path: `${releasePath}/preparations`,
    tags,
    operationId: "createReleasePreparation",
    summary: "准备频道清单",
    request: {
        params: ReleaseParamsSchema,
        body: { content: { "application/json": { schema: CreatePreparationSchema } } },
    },
    responses: {
        201: {
            description: "发布准备",
            content: { "application/json": { schema: PreparationSchema } },
        },
        ...errorResponses,
    },
});

const createPausePreparationRoute = createRoute({
    method: "post",
    path: "/{orgId}/projects/{projectId}/channels/{channelId}/pause-preparations",
    tags,
    operationId: "createPausePreparation",
    summary: "准备频道暂停清单",
    request: { params: ChannelDeploymentParamsSchema },
    responses: {
        201: {
            description: "暂停准备",
            content: { "application/json": { schema: PreparationSchema } },
        },
        ...errorResponses,
    },
});

const listPreparationsRoute = createRoute({
    method: "get",
    path: `${releasePath}/preparations`,
    tags,
    operationId: "listReleasePreparations",
    summary: "列出发布准备",
    request: { params: ReleaseParamsSchema },
    responses: {
        200: {
            description: "发布准备列表",
            content: { "application/json": { schema: PreparationListSchema } },
        },
        ...errorResponses,
    },
});

const getPreparationRoute = createRoute({
    method: "get",
    path: "/{orgId}/projects/{projectId}/preparations/{preparationId}",
    tags,
    operationId: "getReleasePreparation",
    summary: "获取发布准备",
    request: { params: PreparationParamsSchema },
    responses: {
        200: {
            description: "发布准备",
            content: { "application/json": { schema: PreparationSchema } },
        },
        ...errorResponses,
    },
});

const listPublicationsRoute = createRoute({
    method: "get",
    path: "/{orgId}/projects/{projectId}/preparations/{preparationId}/publications",
    tags,
    operationId: "listPreparationPublications",
    summary: "列出发布准备清单",
    request: { params: PreparationParamsSchema },
    responses: {
        200: {
            description: "清单列表",
            content: { "application/json": { schema: PublicationListSchema } },
        },
        ...errorResponses,
    },
});

const getPublicationRoute = createRoute({
    method: "get",
    path: "/{orgId}/projects/{projectId}/publications/{publicationId}",
    tags,
    operationId: "getManifestPublication",
    summary: "获取清单发布记录",
    request: { params: PublicationParamsSchema },
    responses: {
        200: {
            description: "清单发布记录",
            content: { "application/json": { schema: PublicationSchema } },
        },
        ...errorResponses,
    },
});

const submitSignaturesRoute = createRoute({
    method: "post",
    path: "/{orgId}/projects/{projectId}/publications/{publicationId}/signatures",
    tags,
    operationId: "submitManifestSignatures",
    summary: "提交清单签名",
    request: {
        params: PublicationParamsSchema,
        body: { content: { "application/json": { schema: SubmitSignaturesSchema } } },
    },
    responses: {
        200: {
            description: "验证后的清单发布记录",
            content: { "application/json": { schema: PublicationSchema } },
        },
        ...errorResponses,
    },
});

const renewPublicationRoute = createRoute({
    method: "post",
    path: "/{orgId}/projects/{projectId}/publications/{publicationId}/renewals",
    tags,
    operationId: "renewManifestPublication",
    summary: "创建清单续签候选",
    request: { params: PublicationParamsSchema },
    responses: {
        201: {
            description: "续签候选",
            content: { "application/json": { schema: PublicationSchema } },
        },
        ...errorResponses,
    },
});

const listDeploymentsRoute = createRoute({
    method: "get",
    path: "/{orgId}/projects/{projectId}/channels/{channelId}/deployments",
    tags,
    operationId: "listChannelDeployments",
    summary: "列出频道部署",
    request: { params: ChannelDeploymentParamsSchema },
    responses: {
        200: {
            description: "部署列表",
            content: { "application/json": { schema: DeploymentListSchema } },
        },
        ...errorResponses,
    },
});

const createDeploymentRoute = createRoute({
    method: "post",
    path: "/{orgId}/projects/{projectId}/channels/{channelId}/deployments",
    tags,
    operationId: "deployRelease",
    summary: "部署版本到频道",
    request: {
        params: ChannelDeploymentParamsSchema,
        body: { content: { "application/json": { schema: CreateDeploymentSchema } } },
    },
    responses: {
        201: {
            description: "已创建的部署",
            content: { "application/json": { schema: DeploymentSchema } },
        },
        ...errorResponses,
    },
});

const withdrawRoute = createRoute({
    method: "post",
    path: "/{orgId}/projects/{projectId}/deployments/{deploymentId}/withdrawals",
    tags,
    operationId: "withdrawDeployment",
    summary: "撤回部署",
    request: {
        params: DeploymentParamsSchema,
        body: { content: { "application/json": { schema: WithdrawDeploymentSchema } } },
    },
    responses: {
        204: { description: "已撤回" },
        ...errorResponses,
    },
});

const listNotesRoute = createRoute({
    method: "get",
    path: `${releasePath}/notes`,
    tags,
    operationId: "listReleaseNotes",
    summary: "列出发布说明翻译",
    request: { params: ReleaseParamsSchema },
    responses: {
        200: {
            description: "发布说明列表",
            content: { "application/json": { schema: ReleaseNoteListSchema } },
        },
        ...errorResponses,
    },
});

const upsertNoteRoute = createRoute({
    method: "put",
    path: `${releasePath}/notes/{locale}`,
    tags,
    operationId: "upsertReleaseNote",
    summary: "保存发布说明翻译",
    request: {
        params: ReleaseNoteParamsSchema,
        body: { content: { "application/json": { schema: UpsertReleaseNoteSchema } } },
    },
    responses: {
        200: {
            description: "保存后的发布说明",
            content: { "application/json": { schema: ReleaseNoteSchema } },
        },
        ...errorResponses,
    },
});

const deleteNoteRoute = createRoute({
    method: "delete",
    path: `${releasePath}/notes/{locale}`,
    tags,
    operationId: "deleteReleaseNote",
    summary: "删除发布说明翻译",
    request: { params: ReleaseNoteParamsSchema },
    responses: {
        204: { description: "已删除" },
        ...errorResponses,
    },
});

const listImportsRoute = createRoute({
    method: "get",
    path: "/{orgId}/projects/{projectId}/manifest-imports",
    tags,
    operationId: "listManifestImports",
    summary: "列出兼容清单导入记录",
    request: { params: ManifestImportParamsSchema },
    responses: {
        200: {
            description: "导入记录",
            content: { "application/json": { schema: ManifestImportListSchema } },
        },
        ...errorResponses,
    },
});

const createImportRoute = createRoute({
    method: "post",
    path: "/{orgId}/projects/{projectId}/manifest-imports",
    tags,
    operationId: "createManifestImport",
    summary: "校验并导入兼容清单",
    request: {
        params: ManifestImportParamsSchema,
        body: { content: { "application/json": { schema: CreateManifestImportSchema } } },
    },
    responses: {
        201: {
            description: "导入结果",
            content: { "application/json": { schema: ManifestImportSchema } },
        },
        ...errorResponses,
    },
});

export function createPublishingRoutes() {
    const app = new OpenAPIHono<AppEnv>();

    app.openapi(createPreparationRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, releaseId } = c.req.valid("param");
        const prep = await createReleasePreparation(
            session.user.id,
            orgId,
            projectId,
            releaseId,
            c.req.valid("json").channelId,
            c.get("requestId") ?? null,
        );
        return c.json(prep, 201);
    });

    app.openapi(createPausePreparationRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, channelId } = c.req.valid("param");
        return c.json(
            await createPausePreparation(
                session.user.id,
                orgId,
                projectId,
                channelId,
                c.get("requestId") ?? null,
            ),
            201,
        );
    });

    app.openapi(listPreparationsRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, releaseId } = c.req.valid("param");
        return c.json(
            { items: await listReleasePreparations(session.user.id, orgId, projectId, releaseId) },
            200,
        );
    });

    app.openapi(getPreparationRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, preparationId } = c.req.valid("param");
        return c.json(
            await getReleasePreparation(session.user.id, orgId, projectId, preparationId),
            200,
        );
    });

    app.openapi(listPublicationsRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, preparationId } = c.req.valid("param");
        return c.json(
            {
                items: await listPreparationPublications(
                    session.user.id,
                    orgId,
                    projectId,
                    preparationId,
                ),
            },
            200,
        );
    });

    app.openapi(getPublicationRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, publicationId } = c.req.valid("param");
        return c.json(
            await getManifestPublication(session.user.id, orgId, projectId, publicationId),
            200,
        );
    });

    app.openapi(submitSignaturesRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, publicationId } = c.req.valid("param");
        return c.json(
            await submitManifestSignatures(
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

    app.openapi(renewPublicationRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, publicationId } = c.req.valid("param");
        return c.json(
            await renewManifestPublication(
                session.user.id,
                orgId,
                projectId,
                publicationId,
                c.get("requestId") ?? null,
            ),
            201,
        );
    });

    app.openapi(listDeploymentsRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, channelId } = c.req.valid("param");
        return c.json(
            { items: await listChannelDeployments(session.user.id, orgId, projectId, channelId) },
            200,
        );
    });

    app.openapi(createDeploymentRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, channelId } = c.req.valid("param");
        const body = c.req.valid("json");
        return c.json(
            await deployRelease(
                session.user.id,
                orgId,
                projectId,
                channelId,
                body.releaseId,
                body.preparationId,
                c.get("requestId") ?? null,
            ),
            201,
        );
    });

    app.openapi(withdrawRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, deploymentId } = c.req.valid("param");
        await withdrawDeployment(
            session.user.id,
            orgId,
            projectId,
            deploymentId,
            c.req.valid("json"),
            c.get("requestId") ?? null,
        );
        return c.body(null, 204);
    });

    app.openapi(listNotesRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, releaseId } = c.req.valid("param");
        return c.json(
            { items: await listReleaseNotes(session.user.id, orgId, projectId, releaseId) },
            200,
        );
    });

    app.openapi(upsertNoteRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, releaseId, locale } = c.req.valid("param");
        return c.json(
            await upsertReleaseNote(
                session.user.id,
                orgId,
                projectId,
                releaseId,
                locale,
                c.req.valid("json").notesMarkdown,
                c.get("requestId") ?? null,
            ),
            200,
        );
    });

    app.openapi(deleteNoteRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, releaseId, locale } = c.req.valid("param");
        await deleteReleaseNote(session.user.id, orgId, projectId, releaseId, locale);
        return c.body(null, 204);
    });

    app.get(
        "/:orgId/projects/:projectId/publications/:publicationId/content",
        async (c) => {
            const session = c.get("session");
            const orgId = c.req.param("orgId");
            const projectId = c.req.param("projectId");
            const publicationId = c.req.param("publicationId");
            const content = await getPublicationContent(
                session.user.id,
                orgId,
                projectId,
                publicationId,
            );
            return c.body(content.bytes as Uint8Array<ArrayBuffer>, 200, {
                "content-type": content.contentType,
                "cache-control": "no-store",
                etag: `"${content.sha256}"`,
            });
        },
    );

    app.openapi(listImportsRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId } = c.req.valid("param");
        return c.json(
            { items: await listManifestImports(session.user.id, orgId, projectId) },
            200,
        );
    });

    app.openapi(createImportRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId } = c.req.valid("param");
        const body = c.req.valid("json");
        return c.json(
            await createManifestImport(
                session.user.id,
                orgId,
                projectId,
                body,
                c.get("requestId") ?? null,
            ),
            201,
        );
    });

    return app;
}
