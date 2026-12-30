import { getConfig } from "@/infrastructure/config";
import { ApiError } from "@/infrastructure/http/errors";
import type { AppEnv } from "@/infrastructure/http/middleware";
import { getMetrics } from "@/infrastructure/metrics";
import { getRedis } from "@/infrastructure/redis";
import { isIP } from "node:net";
import { requestScope } from "./admission";
import type { Context, MiddlewareHandler } from "hono";

type LocalBucket = {
    count: number;
    resetAt: number;
};

const MAX_LOCAL_BUCKETS = 10_000;
const REDIS_RATE_LIMIT_LUA = `
local current = redis.call("INCR", KEYS[1])
if current == 1 then
    redis.call("EXPIRE", KEYS[1], ARGV[1])
end
return current
`;

const globalForRateLimit = globalThis as typeof globalThis & {
    __betterApiv3RateLimits?: Map<string, LocalBucket>;
};
const localBuckets = (globalForRateLimit.__betterApiv3RateLimits ??= new Map<
    string,
    LocalBucket
>());

function isRateLimitEnabled(): boolean {
    return getConfig().rateLimit.enabled;
}

function normalizeIp(raw?: string): string | null {
    const ip = raw?.trim();
    if (!ip || ip.length > 64) {
        return null;
    }
    if (isIP(ip) === 4) {
        return ip;
    }
    if (isIP(ip) !== 6 || ip.includes("%")) {
        return null;
    }
    if (ip.toLowerCase().startsWith("::ffff:") && isIP(ip.slice(7)) === 4) {
        return ip.slice(7);
    }
    return new URL("http://[" + ip + "]").hostname.slice(1, -1);
}

export function peerAddress(remoteAddress?: string, forwarded?: string) {
    const peer = normalizeIp(remoteAddress);
    if (!peer) {
        return "unknown";
    }
    const trusted = getConfig().security.trustedProxies.some(
        (value) => normalizeIp(value) === peer,
    );
    if (!trusted || !forwarded) {
        return peer;
    }
    return normalizeIp(forwarded.split(",").at(-1)) ?? peer;
}

function clientIp(c: Context<AppEnv>): string {
    return (
        requestScope.getStore()?.address
        ?? peerAddress(c.env?.remoteAddress, c.req.header("x-forwarded-for"))
    );
}

export async function enforceRate(bucket: string, key: string, limit: number, windowSeconds = 60) {
    if (!isRateLimitEnabled()) {
        return;
    }
    const result = await consumeRateLimit({ bucket, key, limit, windowSeconds });
    if (!result.allowed) {
        getMetrics().rateLimitRejectionsTotal.inc({ bucket });
        throw ApiError.tooManyRequests(undefined, result.retryAfterSeconds);
    }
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
    const resetAt = (windowSlot + 1) * windowMs;
    const retryAfterSeconds = Math.max(1, Math.ceil((resetAt - now) / 1000));
    const redisKey = `rl:${input.bucket}:${input.key}:${windowSlot}`;

    const redis = process.env.NODE_ENV === "test" ? null : getRedis();
    if (redis) {
        try {
            const count = Number(
                await redis.eval(REDIS_RATE_LIMIT_LUA, 1, redisKey, input.windowSeconds + 1),
            );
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
        if (existing) {
            localBuckets.delete(redisKey);
        }
        while (localBuckets.size >= MAX_LOCAL_BUCKETS) {
            const oldestKey = localBuckets.keys().next().value;
            if (!oldestKey) {
                break;
            }
            localBuckets.delete(oldestKey);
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
        const key = options.keyExtractor ? options.keyExtractor(c) : clientIp(c);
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
