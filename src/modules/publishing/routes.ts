import type { AppEnv } from "@/infrastructure/http/middleware";
import { errorResponses } from "@/infrastructure/http/schemas";
import { ReleaseParamsSchema } from "@/modules/releases/schemas";
import { createRoute, OpenAPIHono } from "@hono/zod-openapi";

import { ReleaseNoteListSchema } from "./schemas";
import { listReleaseNotes } from "./service";

const tags = ["Publishing"];
const releasePath = "/{orgId}/projects/{projectId}/releases/{releaseId}";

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

export function createPublishingRoutes() {
    const app = new OpenAPIHono<AppEnv>();

    app.openapi(listNotesRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, releaseId } = c.req.valid("param");
        return c.json({
            items: await listReleaseNotes(
                session.user.id,
                orgId,
                projectId,
                releaseId,
            ),
        }, 200);
    });

    return app;
}
