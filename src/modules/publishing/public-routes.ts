import type { AppEnv } from "@/infrastructure/http/middleware";
import { errorResponses } from "@/infrastructure/http/schemas";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { getPublicReleaseNotes } from "./public-service";

const PublicParamsSchema = z.object({
    org: z.string().min(1).max(63),
    project: z.string().min(1).max(63),
});

const releaseNotesRoute = createRoute({
    method: "get",
    path: "/{org}/{project}/releases/{releaseId}/notes",
    tags: ["Releases"],
    operationId: "getPublicReleaseNotes",
    summary: "获取本地化发布说明",
    request: {
        params: PublicParamsSchema.extend({ releaseId: z.uuid() }),
        query: z.object({ locale: z.string().min(2).max(35).optional() }),
    },
    responses: {
        200: {
            description: "发布说明",
            content: {
                "application/json": {
                    schema: z.object({
                        releaseId: z.uuid(),
                        version: z.string(),
                        versionCode: z.number().int(),
                        requestedLocale: z.string(),
                        locale: z.string(),
                        fallbackUsed: z.boolean(),
                        availableLocales: z.array(z.string()),
                        notesMarkdown: z
                            .string()
                            .describe(
                                "开头的 <summary> 元素包含已转义的纯文本更新描述，其后为详细更新日志。未填写发布说明时返回空字符串。",
                            ),
                        githubPublished: z.boolean().describe("是否已发布 GitHub Release"),
                    }),
                },
            },
        },
        304: { description: "内容未变更" },
        ...errorResponses,
    },
});

export function createPublishingPublicRoutes() {
    const app = new OpenAPIHono<AppEnv>();

    app.openapi(releaseNotesRoute, async (c) => {
        const { org, project, releaseId } = c.req.valid("param");
        const { locale } = c.req.valid("query");
        const { stale, ...notes } = await getPublicReleaseNotes({
            org,
            project,
            releaseId,
            queryLocale: locale ?? null,
            acceptLanguage: c.req.header("accept-language") ?? null,
        });
        const headers: Record<string, string> = {
            "cache-control": "public, max-age=60, stale-while-revalidate=30",
            "content-language": notes.locale,
            vary: "Accept-Language",
        };
        if (stale) {
            headers.warning = '110 - "Response is Stale"';
        }
        return c.json(notes, 200, headers);
    });

    return app;
}
