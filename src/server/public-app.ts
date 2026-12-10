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
import { createRepositoryPublicRoutes } from "@/modules/repositories/public-routes";
import { createSparklePublicRoutes } from "@/modules/sparkle/public-routes";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { sql } from "drizzle-orm";
import { cors } from "hono/cors";
import { createHash } from "node:crypto";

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

const CONDITIONAL_304_HEADERS = [
    "etag",
    "cache-control",
    "expires",
    "date",
    "location",
    "vary",
    "warning",
    "link",
    "content-digest",
    "content-language",
    "access-control-allow-origin",
    "access-control-expose-headers",
    "x-request-id",
    "x-content-type-options",
    "referrer-policy",
] as const;

function etagMatchesHeader(ifNoneMatch: string, etagValue: string): boolean {
    const trimmed = ifNoneMatch.trim();
    if (trimmed === "*") {
        return true;
    }
    const stripWeak = (value: string) => value.trim().replace(/^W\//i, "");
    const target = stripWeak(etagValue);
    return trimmed.split(",").some((candidate) => stripWeak(candidate) === target);
}

export function createPublicApp() {
    const app = new OpenAPIHono<AppEnv>({
        defaultHook: validationHook,
        strict: false,
    }).basePath("/v3");

    app.use("*", requestContext({ surface: "public" }));
    app.use("*", secureHeaders());
    app.use(
        "*",
        cors({
            origin: "*",
            allowMethods: ["GET", "HEAD", "POST", "OPTIONS"],
            allowHeaders: ["Content-Type", "If-None-Match", "X-Request-Id", "Authorization"],
            exposeHeaders: [
                "ETag",
                "Content-Language",
                "X-Request-Id",
                "Content-Digest",
                "Link",
                "Warning",
            ],
        }),
    );
    app.use("*", async (c, next) => {
        await next();
        if (
            (
                c.req.method !== "GET" && c.req.method !== "HEAD"
            ) ||
            c.res.status !== 200
        ) {
            return;
        }
        const ifNoneMatch = c.req.header("if-none-match");
        let etagValue = c.res.headers.get("etag");
        if (!etagValue) {
            const clone = c.res.clone();
            const buf = new Uint8Array(await clone.arrayBuffer());
            const hash = createHash("sha256").update(buf).digest("hex");
            etagValue = `"${hash}"`;
            c.res.headers.set("etag", etagValue);
        }
        if (ifNoneMatch && etagMatchesHeader(ifNoneMatch, etagValue)) {
            const headers = new Headers();
            for (const name of CONDITIONAL_304_HEADERS) {
                const value = c.res.headers.get(name);
                if (value !== null) {
                    headers.set(name, value);
                }
            }
            c.res = new Response(null, { status: 304, headers });
        }
    });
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
                storage = (
                    await headBucket()
                )
                    ? "ok"
                    : "error";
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
        return c.json(
            body,
            isReady
                ? 200
                : 503,
        );
    });

    app.route("/", createProjectPublicRoutes());
    app.route("/", createPublishingPublicRoutes());
    app.route("/", createSparklePublicRoutes());
    app.route("/", createRepositoryPublicRoutes());
    app.route("/", createAnnouncementPublicRoutes());
    app.route("/", createLobbyPublicRoutes());

    app.doc31("/openapi.json", publicDocConfig);

    app.notFound((c) => problemResponse(c, ApiError.notFound("ROUTE_NOT_FOUND", "接口不存在")));
    app.onError((error, c) => problemResponse(c, error));

    return app;
}
