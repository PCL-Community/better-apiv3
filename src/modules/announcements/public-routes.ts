import { etagMatchesHeader } from "@/infrastructure/http/cache";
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
        304: { description: "内容未变更" },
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
        304: { description: "内容未变更" },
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

        const headers: Record<string, string> = {
            "cache-control": result.cacheControl,
            etag: result.etag,
            vary: "Accept-Language",
        };
        if (result.stale) {
            headers.warning = "110 - \"Response is Stale\"";
        }
        if (etagMatchesHeader(c.req.header("if-none-match"), result.etag)) {
            return c.body(null, 304, headers);
        }
        return c.body(result.json, 200, { ...headers, "content-type": "application/json" });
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

        const headers: Record<string, string> = {
            "cache-control": result.cacheControl,
            etag: result.etag,
            "content-language": result.locale,
            vary: "Accept-Language",
        };
        if (result.stale) {
            headers.warning = "110 - \"Response is Stale\"";
        }
        if (etagMatchesHeader(c.req.header("if-none-match"), result.etag)) {
            return c.body(null, 304, headers);
        }
        return c.body(result.json, 200, { ...headers, "content-type": "application/json" });
    });

    return app;
}
