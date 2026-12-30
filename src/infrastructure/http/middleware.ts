import type { MiddlewareHandler } from "hono";
import { routePath } from "hono/route";
import { randomFillSync } from "node:crypto";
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

// Batched CSPRNG RFC 4122 v4 UUID generator (1 syscall per 256 UUIDs).
const HEX_BYTES = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));
const UUID_POOL_SIZE = 4096;
const uuidPool = Buffer.allocUnsafe(UUID_POOL_SIZE);
let uuidPoolOffset = UUID_POOL_SIZE;

export function fastUuid(): string {
    if (uuidPoolOffset + 16 > UUID_POOL_SIZE) {
        randomFillSync(uuidPool);
        uuidPoolOffset = 0;
    }
    const o = uuidPoolOffset;
    uuidPoolOffset += 16;
    const b = uuidPool;
    const b6 = (b[o + 6]! & 0x0f) | 0x40;
    const b8 = (b[o + 8]! & 0x3f) | 0x80;
    return (
        HEX_BYTES[b[o]!]!
        + HEX_BYTES[b[o + 1]!]!
        + HEX_BYTES[b[o + 2]!]!
        + HEX_BYTES[b[o + 3]!]!
        + "-"
        + HEX_BYTES[b[o + 4]!]!
        + HEX_BYTES[b[o + 5]!]!
        + "-"
        + HEX_BYTES[b6]!
        + HEX_BYTES[b[o + 7]!]!
        + "-"
        + HEX_BYTES[b8]!
        + HEX_BYTES[b[o + 9]!]!
        + "-"
        + HEX_BYTES[b[o + 10]!]!
        + HEX_BYTES[b[o + 11]!]!
        + HEX_BYTES[b[o + 12]!]!
        + HEX_BYTES[b[o + 13]!]!
        + HEX_BYTES[b[o + 14]!]!
        + HEX_BYTES[b[o + 15]!]!
    );
}

export function sanitizeRequestId(raw: string | null | undefined): string {
    const trimmed = raw?.trim();
    if (trimmed && REQUEST_ID_RE.test(trimmed)) {
        return trimmed;
    }
    return fastUuid();
}

export function requestContext(options?: {
    surface?: "public" | "admin" | "machine";
}): MiddlewareHandler<AppEnv> {
    const surface = options?.surface ?? "unknown";
    return async (c, next) => {
        const requestId = sanitizeRequestId(c.req.header("x-request-id"));
        const rootLogger = getLogger();
        c.set("requestId", requestId);
        c.set("logger", rootLogger);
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

        if (rootLogger.isLevelEnabled("info")) {
            const locale = c.req.query("locale") ?? c.res.headers.get("content-language");
            rootLogger.info(
                {
                    requestId,
                    method: c.req.method,
                    path: c.req.path,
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
