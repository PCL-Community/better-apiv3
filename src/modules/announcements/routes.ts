import type { AppEnv } from "@/infrastructure/http/middleware";
import { errorResponses, problemContent } from "@/infrastructure/http/schemas";
import { renderMarkdown } from "@/lib/markdown";
import { ProjectParamsSchema } from "@/modules/projects/schemas";
import { requireProjectRole } from "@/modules/projects/service";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";

import {
    AnnouncementDetailSchema,
    AnnouncementListSchema,
    AnnouncementParamsSchema,
    AnnouncementTranslationSchema,
    ArchiveAnnouncementSchema,
    CreateAnnouncementSchema,
    PreviewMarkdownResultSchema,
    PreviewMarkdownSchema,
    PublishAnnouncementSchema,
    TranslationParamsSchema,
    UpdateAnnouncementSchema,
    UpsertTranslationSchema,
} from "./schemas";
import {
    archiveProjectAnnouncement,
    copyDefaultAnnouncementTranslation,
    createProjectAnnouncement,
    deleteAnnouncementTranslation,
    deleteProjectAnnouncement,
    getAnnouncementTranslation,
    getProjectAnnouncement,
    listProjectAnnouncements,
    publishProjectAnnouncement,
    updateProjectAnnouncement,
    upsertAnnouncementTranslation,
} from "./service";

const tags = ["Announcements"];

const listRoute = createRoute({
    method: "get",
    path: "/{orgId}/projects/{projectId}/announcements",
    tags,
    operationId: "listProjectAnnouncements",
    summary: "列出项目公告",
    request: { params: ProjectParamsSchema },
    responses: {
        200: {
            description: "公告列表",
            content: { "application/json": { schema: AnnouncementListSchema } },
        },
        ...errorResponses,
    },
});

const createRouteDefinition = createRoute({
    method: "post",
    path: "/{orgId}/projects/{projectId}/announcements",
    tags,
    operationId: "createProjectAnnouncement",
    summary: "创建公告草稿",
    request: {
        params: ProjectParamsSchema,
        body: { content: { "application/json": { schema: CreateAnnouncementSchema } } },
    },
    responses: {
        201: {
            description: "已创建的公告",
            content: { "application/json": { schema: AnnouncementDetailSchema } },
        },
        ...errorResponses,
    },
});

const getRoute = createRoute({
    method: "get",
    path: "/{orgId}/projects/{projectId}/announcements/{announcementId}",
    tags,
    operationId: "getProjectAnnouncement",
    summary: "获取公告详情和翻译",
    request: { params: AnnouncementParamsSchema },
    responses: {
        200: {
            description: "公告详情",
            content: { "application/json": { schema: AnnouncementDetailSchema } },
        },
        ...errorResponses,
    },
});

const updateRoute = createRoute({
    method: "patch",
    path: "/{orgId}/projects/{projectId}/announcements/{announcementId}",
    tags,
    operationId: "updateProjectAnnouncement",
    summary: "修改公告元数据",
    request: {
        params: AnnouncementParamsSchema,
        body: { content: { "application/json": { schema: UpdateAnnouncementSchema } } },
    },
    responses: {
        200: {
            description: "更新后的公告",
            content: { "application/json": { schema: AnnouncementDetailSchema } },
        },
        ...errorResponses,
    },
});

const publishRoute = createRoute({
    method: "post",
    path: "/{orgId}/projects/{projectId}/announcements/{announcementId}/publish",
    tags,
    operationId: "publishProjectAnnouncement",
    summary: "发布公告",
    request: {
        params: AnnouncementParamsSchema,
        body: { content: { "application/json": { schema: PublishAnnouncementSchema } } },
    },
    responses: {
        200: {
            description: "已发布的公告",
            content: { "application/json": { schema: AnnouncementDetailSchema } },
        },
        422: { description: "缺少项目默认语言的公告译文", content: problemContent },
        ...errorResponses,
    },
});

const archiveRoute = createRoute({
    method: "post",
    path: "/{orgId}/projects/{projectId}/announcements/{announcementId}/archive",
    tags,
    operationId: "archiveProjectAnnouncement",
    summary: "归档公告",
    request: {
        params: AnnouncementParamsSchema,
        body: { content: { "application/json": { schema: ArchiveAnnouncementSchema } } },
    },
    responses: {
        200: {
            description: "已归档的公告",
            content: { "application/json": { schema: AnnouncementDetailSchema } },
        },
        ...errorResponses,
    },
});

const deleteRoute = createRoute({
    method: "delete",
    path: "/{orgId}/projects/{projectId}/announcements/{announcementId}",
    tags,
    operationId: "deleteProjectAnnouncement",
    summary: "删除公告草稿",
    request: {
        params: AnnouncementParamsSchema,
        query: z.object({ rowVersion: z.coerce.number().int().positive() }),
    },
    responses: {
        204: { description: "已删除" },
        ...errorResponses,
    },
});

const getTranslationRoute = createRoute({
    method: "get",
    path: "/{orgId}/projects/{projectId}/announcements/{announcementId}/translations/{locale}",
    tags,
    operationId: "getAnnouncementTranslation",
    summary: "获取公告翻译",
    request: { params: TranslationParamsSchema },
    responses: {
        200: {
            description: "公告翻译",
            content: { "application/json": { schema: AnnouncementTranslationSchema } },
        },
        ...errorResponses,
    },
});

const upsertTranslationRoute = createRoute({
    method: "put",
    path: "/{orgId}/projects/{projectId}/announcements/{announcementId}/translations/{locale}",
    tags,
    operationId: "upsertAnnouncementTranslation",
    summary: "保存公告翻译",
    request: {
        params: TranslationParamsSchema,
        body: { content: { "application/json": { schema: UpsertTranslationSchema } } },
    },
    responses: {
        200: {
            description: "更新后的公告",
            content: { "application/json": { schema: AnnouncementDetailSchema } },
        },
        ...errorResponses,
    },
});

const deleteTranslationRoute = createRoute({
    method: "delete",
    path: "/{orgId}/projects/{projectId}/announcements/{announcementId}/translations/{locale}",
    tags,
    operationId: "deleteAnnouncementTranslation",
    summary: "删除公告翻译",
    request: {
        params: TranslationParamsSchema,
        query: z.object({ rowVersion: z.coerce.number().int().positive().optional() }),
    },
    responses: {
        204: { description: "已删除" },
        ...errorResponses,
    },
});

const copyTranslationRoute = createRoute({
    method: "post",
    path: "/{orgId}/projects/{projectId}/announcements/{announcementId}/translations/{locale}/copy",
    tags,
    operationId: "copyDefaultAnnouncementTranslation",
    summary: "从默认语言复制公告翻译",
    request: { params: TranslationParamsSchema },
    responses: {
        200: {
            description: "更新后的公告",
            content: { "application/json": { schema: AnnouncementDetailSchema } },
        },
        ...errorResponses,
    },
});

const previewRoute = createRoute({
    method: "post",
    path: "/{orgId}/projects/{projectId}/announcements/preview",
    tags,
    operationId: "previewAnnouncementMarkdown",
    summary: "预览并净化公告 Markdown",
    request: {
        params: ProjectParamsSchema,
        body: { content: { "application/json": { schema: PreviewMarkdownSchema } } },
    },
    responses: {
        200: {
            description: "净化后的 HTML",
            content: { "application/json": { schema: PreviewMarkdownResultSchema } },
        },
        ...errorResponses,
    },
});

export function createAnnouncementRoutes() {
    const app = new OpenAPIHono<AppEnv>();

    app.openapi(previewRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId } = c.req.valid("param");
        await requireProjectRole(session.user.id, orgId, projectId, "viewer");
        const { bodyMarkdown } = c.req.valid("json");
        return c.json({ html: renderMarkdown(bodyMarkdown) }, 200);
    });

    app.openapi(listRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId } = c.req.valid("param");
        const items = await listProjectAnnouncements(session.user.id, orgId, projectId);
        return c.json({ items, nextCursor: null }, 200);
    });

    app.openapi(createRouteDefinition, async (c) => {
        const session = c.get("session");
        const { orgId, projectId } = c.req.valid("param");
        const announcement = await createProjectAnnouncement(
            session.user.id,
            orgId,
            projectId,
            c.req.valid("json"),
            c.get("requestId") ?? null,
        );
        return c.json(announcement, 201);
    });

    app.openapi(getRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, announcementId } = c.req.valid("param");
        const announcement = await getProjectAnnouncement(
            session.user.id,
            orgId,
            projectId,
            announcementId,
        );
        return c.json(announcement, 200);
    });

    app.openapi(updateRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, announcementId } = c.req.valid("param");
        const announcement = await updateProjectAnnouncement(
            session.user.id,
            orgId,
            projectId,
            announcementId,
            c.req.valid("json"),
            c.get("requestId") ?? null,
        );
        return c.json(announcement, 200);
    });

    app.openapi(publishRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, announcementId } = c.req.valid("param");
        const { rowVersion } = c.req.valid("json");
        const announcement = await publishProjectAnnouncement(
            session.user.id,
            orgId,
            projectId,
            announcementId,
            rowVersion,
            c.get("requestId") ?? null,
        );
        return c.json(announcement, 200);
    });

    app.openapi(archiveRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, announcementId } = c.req.valid("param");
        const { rowVersion } = c.req.valid("json");
        const announcement = await archiveProjectAnnouncement(
            session.user.id,
            orgId,
            projectId,
            announcementId,
            rowVersion,
            c.get("requestId") ?? null,
        );
        return c.json(announcement, 200);
    });

    app.openapi(deleteRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, announcementId } = c.req.valid("param");
        await deleteProjectAnnouncement(
            session.user.id,
            orgId,
            projectId,
            announcementId,
            c.req.valid("query").rowVersion,
            c.get("requestId") ?? null,
        );
        return c.body(null, 204);
    });

    app.openapi(getTranslationRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, announcementId, locale } = c.req.valid("param");
        const translation = await getAnnouncementTranslation(
            session.user.id,
            orgId,
            projectId,
            announcementId,
            locale,
        );
        return c.json(translation, 200);
    });

    app.openapi(upsertTranslationRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, announcementId, locale } = c.req.valid("param");
        const announcement = await upsertAnnouncementTranslation(
            session.user.id,
            orgId,
            projectId,
            announcementId,
            locale,
            c.req.valid("json"),
            c.get("requestId") ?? null,
        );
        return c.json(announcement, 200);
    });

    app.openapi(deleteTranslationRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, announcementId, locale } = c.req.valid("param");
        await deleteAnnouncementTranslation(
            session.user.id,
            orgId,
            projectId,
            announcementId,
            locale,
            c.get("requestId") ?? null,
            c.req.valid("query").rowVersion,
        );
        return c.body(null, 204);
    });

    app.openapi(copyTranslationRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, announcementId, locale } = c.req.valid("param");
        const announcement = await copyDefaultAnnouncementTranslation(
            session.user.id,
            orgId,
            projectId,
            announcementId,
            locale,
            c.get("requestId") ?? null,
        );
        return c.json(announcement, 200);
    });

    return app;
}
