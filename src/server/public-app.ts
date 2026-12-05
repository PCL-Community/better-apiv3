import { ApiError, problemResponse, validationHook } from "@/infrastructure/http/errors";
import { type AppEnv, requestContext, secureHeaders } from "@/infrastructure/http/middleware";
import { createAnnouncementPublicRoutes } from "@/modules/announcements/public-routes";
import { createLobbyPublicRoutes } from "@/modules/lobby/public-routes";
import { createProjectPublicRoutes } from "@/modules/projects/public-routes";
import { createPublishingPublicRoutes } from "@/modules/publishing/public-routes";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { cors } from "hono/cors";
import { etag } from "hono/etag";

import { publicDocConfig } from "./doc-config";

const healthRoute = createRoute({
    method: "get",
    path: "/health",
    tags: ["System"],
    operationId: "getPublicHealth",
    summary: "公共 API 健康检查",
    responses: {
        200: {
            description: "服务正常",
            content: {
                "application/json": {
                    schema: z.object({
                        status: z.literal("ok"),
                        time: z.iso.datetime(),
                    }),
                },
            },
        },
    },
});

export function createPublicApp() {
    const app = new OpenAPIHono<AppEnv>({
        defaultHook: validationHook,
    }).basePath("/v3");

    app.use("*", requestContext());
    app.use("*", secureHeaders());
    app.use("*", etag());
    app.use(
        "*",
        cors({
            origin: "*",
            allowMethods: ["GET", "HEAD", "POST", "OPTIONS"],
            allowHeaders: ["Content-Type", "If-None-Match", "X-Request-Id", "Authorization"],
            exposeHeaders: ["ETag", "Content-Language", "X-Request-Id"],
        }),
    );

    app.openapi(healthRoute, (c) => {
        c.header("cache-control", "no-store");
        return c.json(
            {
                status: "ok" as const,
                time: new Date().toISOString(),
            },
            200,
        );
    });

    app.route("/", createProjectPublicRoutes());
    app.route("/", createPublishingPublicRoutes());
    app.route("/", createAnnouncementPublicRoutes());
    app.route("/", createLobbyPublicRoutes());

    app.doc31("/openapi.json", publicDocConfig);

    app.notFound((c) => problemResponse(c, ApiError.notFound("ROUTE_NOT_FOUND", "接口不存在")));
    app.onError((error, c) => problemResponse(c, error));

    return app;
}
