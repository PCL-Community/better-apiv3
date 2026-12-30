import type { MiddlewareHandler } from "hono";
import { routePath } from "hono/route";
import type { Logger } from "pino";

import type { AuthSession } from "../auth/types";
import { getEnv } from "../config";
import { getMetrics, normalizeRoutePath } from "../metrics";
import { ApiError } from "./errors";
import { getLogger } from "./logger";

export type AppEnv = {
    Bindings: {
        remoteAddress?: string;
    };
    Variables: {
        requestId: string;
        logger: Logger;
        session: AuthSession;
    };
};

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

const REQUEST_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;

export function sanitizeRequestId(raw: string | null | undefined): string {
    const trimmed = raw?.trim();
    if (trimmed && REQUEST_ID_RE.test(trimmed)) {
        return trimmed;
    }
    return crypto.randomUUID();
}

export function requestContext(options?: {
    surface?: "public" | "admin" | "machine";
}): MiddlewareHandler<AppEnv> {
    const surface = options?.surface ?? "unknown";
    return async (c, next) => {
        const requestId = sanitizeRequestId(c.req.header("x-request-id"));
        const logger = getLogger().child({ requestId });
        c.set("requestId", requestId);
        c.set("logger", logger);
        const startedAt = performance.now();

        await next();

        const durationMs = performance.now() - startedAt;
        const matchedRoute = routePath(c, -1);
        const route =
            c.res.status === 404 && (!matchedRoute || matchedRoute === "/*" || matchedRoute === "*")
                ? "_unmatched"
                : matchedRoute && matchedRoute !== "/*" && matchedRoute !== "*"
                  ? matchedRoute
                  : normalizeRoutePath(c.req.path);
        const status = String(c.res.status);
        const metrics = getMetrics();
        metrics.httpRequestsTotal.inc({ surface, method: c.req.method, route, status });
        metrics.httpRequestDurationSeconds.observe(durationMs / 1000, {
            surface,
            method: c.req.method,
            route,
        });

        if (logger.isLevelEnabled("info")) {
            const url = new URL(c.req.url);
            const locale = url.searchParams.get("locale") ?? c.res.headers.get("content-language");
            logger.info(
                {
                    method: c.req.method,
                    path: url.pathname,
                    status: c.res.status,
                    durationMs: Math.round(durationMs),
                    ...(locale ? { locale } : {}),
                },
                "request",
            );
        }
        c.header("x-request-id", requestId);
    };
}

export function originGuard(): MiddlewareHandler<AppEnv> {
    return async (c, next) => {
        if (SAFE_METHODS.has(c.req.method)) {
            await next();
            return;
        }

        const origin = c.req.header("origin");
        const fetchSite = c.req.header("sec-fetch-site");
        const allowedOrigin = getEnv().APP_ORIGIN;

        if (origin === allowedOrigin) {
            await next();
            return;
        }

        if (!origin && fetchSite === "same-origin") {
            await next();
            return;
        }

        throw new ApiError(403, "CSRF_ORIGIN_REJECTED", "请求来源不受信任");
    };
}

export function secureHeaders(): MiddlewareHandler<AppEnv> {
    return async (c, next) => {
        await next();
        c.header("x-content-type-options", "nosniff");
        c.header("referrer-policy", "no-referrer");
    };
}
