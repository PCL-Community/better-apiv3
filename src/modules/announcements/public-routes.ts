import type { AppEnv } from "@/infrastructure/http/middleware";
import { errorResponses } from "@/infrastructure/http/schemas";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";

import {
    PublicAnnouncementDetailParamsSchema,
    PublicAnnouncementDetailSchema,
    PublicAnnouncementListSchema,
    PublicAnnouncementParamsSchema,
    PublicAnnouncementQuerySchema,
} from "./schemas";
import { getPublicProjectAnnouncement, listPublicProjectAnnouncements } from "./service";

const tags = ["Announcements"];

const listRoute = createRoute({
    method: "get",
    path: "/{org}/{project}/announcements",
    tags,
    operationId: "listPublicAnnouncements",
    summary: "列出当前公开公告",
    request: {
        params: PublicAnnouncementParamsSchema,
        query: PublicAnnouncementQuerySchema,
    },
    responses: {
        200: {
            description: "公告列表",
            content: { "application/json": { schema: PublicAnnouncementListSchema } },
        },
        ...errorResponses,
    },
});

const detailQuerySchema = z.object({
    locale: z.string().trim().max(35).optional(),
});

const detailRoute = createRoute({
    method: "get",
    path: "/{org}/{project}/announcements/{announcementId}",
    tags,
    operationId: "getPublicAnnouncement",
    summary: "获取单条公开公告",
    request: {
        params: PublicAnnouncementDetailParamsSchema,
        query: detailQuerySchema,
    },
    responses: {
        200: {
            description: "公告详情",
            content: { "application/json": { schema: PublicAnnouncementDetailSchema } },
        },
        ...errorResponses,
    },
});

export function createAnnouncementPublicRoutes() {
    const app = new OpenAPIHono<AppEnv>();

    app.openapi(listRoute, async (c) => {
        const { org, project } = c.req.valid("param");
        const query = c.req.valid("query");
        const result = await listPublicProjectAnnouncements({
            orgSlug: org,
            projectSlug: project,
            query,
            acceptLanguage: c.req.header("accept-language") ?? null,
        });

        const swr = Math.min(30, result.maxAge);
        const headers: Record<string, string> = {
            "cache-control": `public, max-age=${result.maxAge}, stale-while-revalidate=${swr}`,
            vary: "Accept-Language",
        };
        if (result.stale) {
            headers.warning = "110 - \"Response is Stale\"";
        }
        return c.json(
            {
                items: result.items,
                nextCursor: result.nextCursor,
                requestedLocale: result.requestedLocale,
            },
            200,
            headers,
        );
    });

    app.openapi(detailRoute, async (c) => {
        const { org, project, announcementId } = c.req.valid("param");
        const { locale } = c.req.valid("query");
        const result = await getPublicProjectAnnouncement({
            orgSlug: org,
            projectSlug: project,
            announcementId,
            locale,
            acceptLanguage: c.req.header("accept-language") ?? null,
        });

        const swr = Math.min(30, result.maxAge);
        const headers: Record<string, string> = {
            "cache-control": `public, max-age=${result.maxAge}, stale-while-revalidate=${swr}`,
            "content-language": result.announcement.locale,
            vary: "Accept-Language",
        };
        if (result.stale) {
            headers.warning = "110 - \"Response is Stale\"";
        }
        return c.json(
            {
                ...result.announcement,
                requestedLocale: result.requestedLocale,
            },
            200,
            headers,
        );
    });

    return app;
}
