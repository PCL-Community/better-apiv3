import type { MiddlewareHandler } from "hono";
import type { Logger } from "pino";

import type { AuthSession } from "../auth/types";
import { getEnv } from "../env";
import { getMetrics, normalizeRoutePath } from "../metrics";
import { ApiError } from "./errors";
import { getLogger } from "./logger";

export type AppEnv = {
    Variables: {
        requestId: string;
        logger: Logger;
        session: AuthSession;
    };
};

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function requestContext(): MiddlewareHandler<AppEnv> {
    return async (c, next) => {
        const requestId = c.req.header("x-request-id") ?? crypto.randomUUID();
        const logger = getLogger().child({ requestId });
        c.set("requestId", requestId);
        c.set("logger", logger);
        const startedAt = performance.now();

        await next();

        const durationMs = performance.now() - startedAt;
        const url = new URL(c.req.url);
        const route = normalizeRoutePath(url.pathname);
        const status = String(c.res.status);
        const metrics = getMetrics();
        metrics.httpRequestsTotal.inc({ method: c.req.method, route, status });
        metrics.httpRequestDurationSeconds.observe(durationMs / 1000, {
            method: c.req.method,
            route,
        });

        const locale = url.searchParams.get("locale") ?? c.res.headers.get("content-language")
                       ?? undefined;
        logger.info(
            {
                method: c.req.method,
                path: url.pathname,
                status: c.res.status,
                durationMs: Math.round(durationMs),
                ...(
                    locale
                        ? { locale }
                        : {}
                ),
            },
            "request",
        );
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
