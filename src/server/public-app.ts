import { admit } from "@/infrastructure/http/admission";
import { getPool, inDatabaseScope } from "@/infrastructure/db";
import { getConfig } from "@/infrastructure/config";
import { etagMatchesHeader } from "@/infrastructure/http/cache";
import { ApiError, problemResponse, validationHook } from "@/infrastructure/http/errors";
import { type AppEnv, requestContext, secureHeaders } from "@/infrastructure/http/middleware";
import { rateLimitMiddleware } from "@/infrastructure/http/rate-limit";
import { getRedis } from "@/infrastructure/redis";
import { headBucket, isStorageConfigured } from "@/infrastructure/storage/s3";
import { createAnnouncementPublicRoutes } from "@/modules/announcements/public-routes";
import { createAutomationPublicRoutes } from "@/modules/automation/routes";
import { createLobbyPublicRoutes } from "@/modules/lobby/public-routes";
import { createProjectPublicRoutes } from "@/modules/projects/public-routes";
import { createPublishingPublicRoutes } from "@/modules/publishing/public-routes";
import { createRepositoryPublicRoutes } from "@/modules/repositories/public-routes";
import { createSparklePublicRoutes } from "@/modules/sparkle/public-routes";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { compress } from "hono/compress";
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
    request: {
        query: z.object({
            scope: z
                .enum(["read", "deployment"])
                .optional()
                .describe("部署检查要求 PostgreSQL、Redis 和对象存储均可用，默认检查读取服务。"),
        }),
    },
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
    "x-apiv3-delegation",
    "content-language",
    "access-control-allow-origin",
    "access-control-expose-headers",
    "x-request-id",
    "x-content-type-options",
    "referrer-policy",
] as const;

async function checkDependency(probe: () => Promise<boolean>): Promise<"ok" | "error"> {
    try {
        return (await probe()) ? "ok" : "error";
    } catch {
        return "error";
    }
}

function createPostgresProbe() {
    let pending: Promise<boolean> | undefined;
    return async () => {
        const probe = { text: "SELECT 1", query_timeout: 1_500 };
        pending ??= getPool()
            .query(probe)
            .then(() => true)
            .finally(() => {
                pending = undefined;
            });
        let timer: NodeJS.Timeout | undefined;
        const deadline = new Promise<boolean>((resolve) => {
            timer = setTimeout(() => resolve(false), 1_500);
        });
        try {
            return await Promise.race([pending, deadline]);
        } finally {
            clearTimeout(timer);
        }
    };
}

async function checkDependencies(
    probePostgres: () => Promise<boolean>,
): Promise<z.infer<typeof readySchema>["checks"]> {
    const client = getRedis();
    const [postgres, redis, storage] = await Promise.all([
        checkDependency(probePostgres),
        client ? checkDependency(async () => (await client.ping()) === "PONG") : "skipped",
        isStorageConfigured()
            ? checkDependency(() => headBucket(undefined, AbortSignal.timeout(1_500)))
            : "skipped",
    ] as const);
    return { postgres, redis, storage };
}

export function createPublicApp(options?: { compress?: boolean }) {
    const app = new OpenAPIHono<AppEnv>({
        defaultHook: validationHook,
        strict: false,
    }).basePath("/v3");

    if (options?.compress) {
        const encode = compress();
        app.use("*", async (c, next) => {
            if (c.req.path === "/v3/health" || c.req.path === "/v3/ready") {
                return next();
            }
            await encode(c, next);
            if (c.res.status === 304) {
                c.header("vary", "Accept-Encoding", { append: true });
                // Hono weakens ETags on compression, but skips bodyless responses.
                const etag = c.res.headers.get("etag");
                if (etag && c.req.header("if-none-match")?.trim() === `W/${etag}`) {
                    c.header("etag", `W/${etag}`);
                }
            }
        });
    }
    app.use("*", requestContext({ surface: "public" }));
    app.use("*", secureHeaders());
    app.use("*", (c, next) => inDatabaseScope("public", next));
    app.use(
        "*",
        admit((path) => {
            if (path === "/v3/health" || path === "/v3/ready") {
                return [{ group: "probe", max: 512 }];
            }
            if (path.endsWith("/heartbeat")) {
                return [{ group: "heartbeat", max: 32 }];
            }
            return [{ group: "public", max: getConfig().concurrency.public }];
        }),
    );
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
                "X-ApiV3-Delegation",
                "Link",
                "Warning",
            ],
        }),
    );
    app.use("*", async (c, next) => {
        await next();
        if (
            (c.req.method !== "GET" && c.req.method !== "HEAD")
            || c.res.status !== 200
            || c.res.headers.get("cache-control") === "no-store"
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
            limit: () => getConfig().rateLimit.public,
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

    const probePostgres = createPostgresProbe();
    let readiness: ReturnType<typeof checkDependencies> | undefined;
    let recent:
        { checks: Awaited<ReturnType<typeof checkDependencies>>; until: number } | undefined;
    app.openapi(readyRoute, async (c) => {
        c.header("cache-control", "no-store");
        const checks =
            recent && Date.now() < recent.until
                ? recent.checks
                : await (readiness ??= checkDependencies(probePostgres)
                      .then((value) => {
                          if (process.env.NODE_ENV === "production") {
                              recent = { checks: value, until: Date.now() + 250 };
                          }
                          return value;
                      })
                      .finally(() => {
                          readiness = undefined;
                      }));
        const isReady =
            c.req.valid("query").scope === "deployment"
                ? checks.postgres === "ok" && checks.redis === "ok" && checks.storage === "ok"
                : checks.postgres === "ok" && checks.storage !== "error";
        return c.json(
            {
                status: isReady ? ("ready" as const) : ("degraded" as const),
                checks,
                time: new Date().toISOString(),
            },
            isReady ? 200 : 503,
        );
    });

    app.route("/", createProjectPublicRoutes());
    app.route("/", createAutomationPublicRoutes());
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
