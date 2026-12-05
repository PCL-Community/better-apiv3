import { getDb } from "@/infrastructure/db";
import { getEnv } from "@/infrastructure/env";
import { ApiError, problemResponse, validationHook } from "@/infrastructure/http/errors";
import { type AppEnv, requestContext, secureHeaders } from "@/infrastructure/http/middleware";
import { rateLimitMiddleware } from "@/infrastructure/http/rate-limit";
import { getRedis } from "@/infrastructure/redis";
import { headBucket, isStorageConfigured } from "@/infrastructure/storage/s3";
import { createAnnouncementPublicRoutes } from "@/modules/announcements/public-routes";
import { createLobbyPublicRoutes } from "@/modules/lobby/public-routes";
import { createProjectPublicRoutes } from "@/modules/projects/public-routes";
import { createPublishingPublicRoutes } from "@/modules/publishing/public-routes";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { sql } from "drizzle-orm";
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

const readySchema = z.object({
    status: z.enum(["ready", "degraded"]),
    checks: z.object({
        postgres: z.enum(["ok", "error"]),
        redis: z.enum(["ok", "skipped", "error"]),
        storage: z.enum(["ok", "skipped", "error"]),
    }),
    time: z.iso.datetime(),
});

const readyRoute = createRoute({
    method: "get",
    path: "/ready",
    tags: ["System"],
    operationId: "getPublicReadiness",
    summary: "公共 API 就绪探针",
    responses: {
        200: {
            description: "所有必需依赖就绪",
            content: { "application/json": { schema: readySchema } },
        },
        503: {
            description: "部分依赖不可用",
            content: { "application/json": { schema: readySchema } },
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
            exposeHeaders: ["ETag", "Content-Language", "X-Request-Id", "Content-Digest", "Link"],
        }),
    );
    app.use(
        "*",
        rateLimitMiddleware({
            bucket: "public",
            limit: () => getEnv().RATE_LIMIT_PUBLIC_RPM,
            skip: (c) => c.req.path === "/v3/health" || c.req.path === "/v3/ready",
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

    app.openapi(readyRoute, async (c) => {
        c.header("cache-control", "no-store");
        let postgres: "ok" | "error" = "ok";
        try {
            await getDb().execute(sql`SELECT 1`);
        } catch {
            postgres = "error";
        }

        let redis: "ok" | "skipped" | "error" = "skipped";
        const redisClient = getRedis();
        if (redisClient) {
            try {
                await redisClient.ping();
                redis = "ok";
            } catch {
                redis = "error";
            }
        }

        let storage: "ok" | "skipped" | "error" = "skipped";
        if (isStorageConfigured()) {
            try {
                await headBucket();
                storage = "ok";
            } catch {
                storage = "error";
            }
        }

        const isReady = postgres === "ok" && storage !== "error";
        const body = {
            status: (
                isReady
                    ? "ready"
                    : "degraded"
            ) as "ready" | "degraded",
            checks: { postgres, redis, storage },
            time: new Date().toISOString(),
        };
        return c.json(body,
            isReady
                ? 200
                : 503,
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
