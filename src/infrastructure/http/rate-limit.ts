import { getEnv } from "@/infrastructure/env";
import { ApiError } from "@/infrastructure/http/errors";
import type { AppEnv } from "@/infrastructure/http/middleware";
import { getMetrics } from "@/infrastructure/metrics";
import { getRedis } from "@/infrastructure/redis";
import type { Context, MiddlewareHandler } from "hono";

type LocalBucket = {
    count: number;
    resetAt: number;
};

const localBuckets = new Map<string, LocalBucket>();

function isRateLimitEnabled(): boolean {
    const env = getEnv();
    if (env.RATE_LIMIT_ENABLED !== undefined) {
        return env.RATE_LIMIT_ENABLED;
    }
    return env.NODE_ENV !== "test";
}

function clientIp(c: Context): string {
    const forwarded = c.req.header("x-forwarded-for");
    if (forwarded) {
        const first = forwarded.split(",")[0]?.trim();
        if (first) {
            return first;
        }
    }
    const realIp = c.req.header("x-real-ip")?.trim();
    if (realIp) {
        return realIp;
    }
    return "unknown";
}

export async function consumeRateLimit(input: {
    bucket: string;
    key: string;
    limit: number;
    windowSeconds: number;
}): Promise<{ allowed: boolean; remaining: number; retryAfterSeconds: number }> {
    const now = Date.now();
    const windowMs = input.windowSeconds * 1000;
    const windowSlot = Math.floor(now / windowMs);
    const resetAt = (
                        windowSlot + 1
                    ) * windowMs;
    const retryAfterSeconds = Math.max(1,
        Math.ceil((
                      resetAt - now
                  ) / 1000),
    );
    const redisKey = `rl:${input.bucket}:${input.key}:${windowSlot}`;

    const redis = process.env.NODE_ENV === "test"
        ? null
        : getRedis();
    if (redis) {
        try {
            const count = await redis.incr(redisKey);
            if (count === 1) {
                await redis.expire(redisKey, input.windowSeconds + 1);
            }
            const remaining = Math.max(0, input.limit - count);
            return {
                allowed: count <= input.limit,
                remaining,
                retryAfterSeconds,
            };
        } catch {
            // Fall through to in-memory limiter so outages don't crash requests
        }
    }

    const existing = localBuckets.get(redisKey);
    if (!existing || existing.resetAt <= now) {
        if (localBuckets.size > 10_000) {
            for (const [k, v] of localBuckets.entries()) {
                if (v.resetAt <= now) {
                    localBuckets.delete(k);
                }
            }
        }
        localBuckets.set(redisKey, { count: 1, resetAt });
        return {
            allowed: 1 <= input.limit,
            remaining: Math.max(0, input.limit - 1),
            retryAfterSeconds,
        };
    }

    existing.count += 1;
    return {
        allowed: existing.count <= input.limit,
        remaining: Math.max(0, input.limit - existing.count),
        retryAfterSeconds,
    };
}

export function rateLimitMiddleware(options: {
    bucket: string;
    limit: () => number;
    windowSeconds?: number;
    keyExtractor?: (c: Context<AppEnv>) => string;
    skip?: (c: Context<AppEnv>) => boolean;
}): MiddlewareHandler<AppEnv> {
    const windowSeconds = options.windowSeconds ?? 60;
    return async (c, next) => {
        if (!isRateLimitEnabled() || options.skip?.(c)) {
            await next();
            return;
        }
        const limit = options.limit();
        const key = options.keyExtractor
            ? options.keyExtractor(c)
            : clientIp(c);
        const result = await consumeRateLimit({
            bucket: options.bucket,
            key,
            limit,
            windowSeconds,
        });
        c.header("x-ratelimit-limit", String(limit));
        c.header("x-ratelimit-remaining", String(result.remaining));
        if (!result.allowed) {
            getMetrics().rateLimitRejectionsTotal.inc({ bucket: options.bucket });
            throw ApiError.tooManyRequests("请求过于频繁，请稍后重试", result.retryAfterSeconds);
        }
        await next();
    };
}

export function resetLocalRateLimits(): void {
    localBuckets.clear();
}
