import { inDatabaseScope } from "@/infrastructure/db";
import { getConfig } from "@/infrastructure/config";
import { getMetrics } from "@/infrastructure/metrics";
import { bodyLimit } from "hono/body-limit";
import type { MiddlewareHandler } from "hono";

import { isEmergencyAction, limited, requestScope } from "./admission";
import { ApiError } from "./errors";
import type { AppEnv } from "./middleware";
import { enforceRate } from "./rate-limit";

const safe = new Set(["GET", "HEAD", "OPTIONS"]);

export const adminAdmission: MiddlewareHandler<AppEnv> = async (c, next) => {
    const urgent = isEmergencyAction(c.req.method, c.req.path);
    const start = performance.now();
    let rejected = false;
    try {
        await inDatabaseScope(urgent ? "emergency" : "ordinary", () =>
            limited(
                [
                    urgent
                        ? { group: "emergency", max: 6 }
                        : { group: "admin", max: getConfig().concurrency.admin },
                ],
                async () => {
                    const address = requestScope.getStore()?.address;
                    if (address) {
                        await enforceRate(
                            urgent ? "emergency_entry" : "admin_entry",
                            address,
                            urgent ? 180 : 2400,
                        );
                    }
                    await next();
                },
            ),
        );
    } catch (error) {
        rejected = true;
        if (urgent) {
            getMetrics().emergencyRequestsTotal.inc({
                status: String(error instanceof ApiError ? error.status : 500),
            });
        }
        throw error;
    } finally {
        if (urgent) {
            const metrics = getMetrics();
            if (!rejected) {
                metrics.emergencyRequestsTotal.inc({ status: String(c.res.status) });
            }
            metrics.emergencyDurationSeconds.observe((performance.now() - start) / 1000, {});
        }
    }
};

export const adminQuotas: MiddlewareHandler<AppEnv> = async (c, next) => {
    const { method, path } = c.req;
    const key = c.get("session").user.id;
    if (isEmergencyAction(method, path)) {
        await enforceRate("emergency", key, 30);
        return next();
    }
    const org = /^\/api\/v3\/organizations\/([^/]{1,64})/.exec(path)?.[1];
    const read = safe.has(method);
    const costly =
        /\/automation\/(?:repository(?:\/branches)?|[^/]+\/(?:source|propose))$/.test(path)
        || /\/mirrors\/probe$/.test(path);
    if (read) {
        await enforceRate("admin_read", key, 600);
    }
    if (costly) {
        await enforceRate("admin_remote", key, 30);
    }
    return limited(
        [
            { group: "user", key, max: 12, observe: true },
            ...(org ? [{ group: "organization" as const, key: org, max: 40, observe: true }] : []),
            ...(costly
                ? [
                      { group: "remote" as const, key: "user:" + key, max: 1, observe: true },
                      { group: "remote" as const, key: "org:" + org, max: 2, observe: true },
                      { group: "remote" as const, max: 4, observe: true },
                  ]
                : []),
        ],
        next,
    );
};

const limit = (maxSize: number) =>
    bodyLimit({
        maxSize,
        onError: () => {
            throw new ApiError(413, "BODY_TOO_LARGE", "请求内容过大");
        },
    });

export const boundedJson: MiddlewareHandler<AppEnv> = async (c, next) => {
    if (safe.has(c.req.method) || !c.req.raw.body) {
        return next();
    }
    const maxSize = c.req.path.startsWith("/api/v3/security/")
        ? 64 * 1024
        : c.req.path.includes("/automation/")
          ? 512 * 1024
          : 2 * 1024 * 1024;
    return limit(maxSize)(c, async () => {
        const raw = await c.req.text();
        if (!raw) {
            return next();
        }
        if (!/^application\/json(?:\s*;|$)/i.test(c.req.header("content-type") ?? "")) {
            throw new ApiError(415, "JSON_REQUIRED", "请使用 JSON 提交数据");
        }
        if (Buffer.byteLength(raw) > maxSize) {
            throw new ApiError(413, "BODY_TOO_LARGE", "请求内容过大");
        }
        let data: unknown;
        try {
            data = await c.req.json();
        } catch {
            throw ApiError.badRequest("INVALID_JSON", "JSON 格式无效");
        }
        let count = 0;
        function check(value: unknown, depth: number) {
            if (++count > 50000 || depth > 32 || (Array.isArray(value) && value.length > 10000)) {
                throw ApiError.badRequest("JSON_COMPLEXITY", "请求中的数据项或嵌套层级过多");
            }
            if (value && typeof value === "object") {
                for (const item of Object.values(value)) {
                    check(item, depth + 1);
                }
            }
        }
        check(data, 0);
        return next();
    });
};
