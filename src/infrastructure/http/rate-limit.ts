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
    remoteBase: number;
    dirty: number;
    resetAt: number;
    windowSeconds: number;
};

const MAX_LOCAL_BUCKETS = 10_000;
const BATCH_FLUSH_INTERVAL_MS = 100;
const BATCH_IMMEDIATE_THRESHOLD = 64;
const REDIS_RATE_LIMIT_LUA = `
local current = redis.call("INCR", KEYS[1])
if current == 1 then
    redis.call("EXPIRE", KEYS[1], ARGV[1])
end
return current
`;

const globalForRateLimit = globalThis as typeof globalThis & {
    __betterApiv3RateLimits?: Map<string, LocalBucket>;
    __betterApiv3RateLimitDirty?: Set<string>;
    __betterApiv3RateLimitTimer?: NodeJS.Timeout | null;
};
const localBuckets = (globalForRateLimit.__betterApiv3RateLimits ??= new Map<
    string,
    LocalBucket
>());
const dirtyBuckets = (globalForRateLimit.__betterApiv3RateLimitDirty ??= new Set<string>());

let cachedProxiesSource: readonly string[] | null = null;
let cachedProxiesSet = new Set<string>();

function getTrustedProxySet(): Set<string> {
    const list = getConfig().security.trustedProxies;
    if (list !== cachedProxiesSource) {
        cachedProxiesSource = list;
        const next = new Set<string>();
        for (const item of list) {
            const norm = normalizeIp(item);
            if (norm) {
                next.add(norm);
            }
        }
        cachedProxiesSet = next;
    }
    return cachedProxiesSet;
}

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
    const proxies = getTrustedProxySet();
    if (proxies.size === 0 || !forwarded || !proxies.has(peer)) {
        return peer;
    }
    const lastComma = forwarded.lastIndexOf(",");
    const tail = lastComma >= 0 ? forwarded.slice(lastComma + 1) : forwarded;
    return normalizeIp(tail) ?? peer;
}

function clientIp(c: Context<AppEnv>): string {
    return (
        requestScope.getStore()?.address
        ?? peerAddress(c.env?.remoteAddress, c.req.header("x-forwarded-for"))
    );
}

function flushDirtyBuckets(): void {
    globalForRateLimit.__betterApiv3RateLimitTimer = null;
    if (dirtyBuckets.size === 0) {
        return;
    }
    const redis = process.env.NODE_ENV === "test" ? null : getRedis();
    if (!redis) {
        dirtyBuckets.clear();
        return;
    }
    const keys = Array.from(dirtyBuckets);
    dirtyBuckets.clear();
    const pipe = redis.pipeline();
    const entries: Array<{ key: string; bucket: LocalBucket; sent: number }> = [];
    for (const key of keys) {
        const bucket = localBuckets.get(key);
        if (!bucket || bucket.dirty <= 0) {
            continue;
        }
        const sent = bucket.dirty;
        bucket.dirty = 0;
        pipe.incrby(key, sent);
        pipe.expire(key, bucket.windowSeconds + 1);
        entries.push({ key, bucket, sent });
    }
    if (entries.length === 0) {
        return;
    }
    void pipe
        .exec()
        .then((results) => {
            if (!results) {
                return;
            }
            for (let i = 0; i < entries.length; i += 1) {
                const res = results[i * 2];
                const remoteTotal = res && !res[0] ? Number(res[1]) : NaN;
                const entry = entries[i]!;
                if (Number.isFinite(remoteTotal) && remoteTotal > entry.bucket.count) {
                    // Fold other workers'/pods' count into our local baseline without double-counting.
                    entry.bucket.remoteBase = Math.max(
                        entry.bucket.remoteBase,
                        remoteTotal - entry.bucket.count,
                    );
                }
            }
        })
        .catch(() => {
            // Keep local accounting if Redis is transiently unreachable.
        });
}

function scheduleBatchFlush(): void {
    if (!globalForRateLimit.__betterApiv3RateLimitTimer) {
        const timer = setTimeout(flushDirtyBuckets, BATCH_FLUSH_INTERVAL_MS);
        timer.unref();
        globalForRateLimit.__betterApiv3RateLimitTimer = timer;
    }
}

/**
 * Synchronous, zero-Redis-RTT rate limit check for high-throughput public reads.
 * Enforces exact local counting immediately and batches deltas to Redis asynchronously.
 */
export function consumePublicRateLimitFast(input: {
    bucket: string;
    key: string;
    limit: number;
    windowSeconds?: number;
}): { allowed: boolean; remaining: number; retryAfterSeconds: number } {
    const windowSeconds = input.windowSeconds ?? 60;
    const now = Date.now();
    const windowMs = windowSeconds * 1000;
    const windowSlot = Math.floor(now / windowMs);
    const resetAt = (windowSlot + 1) * windowMs;
    const retryAfterSeconds = Math.max(1, Math.ceil((resetAt - now) / 1000));
    const redisKey = `rl:${input.bucket}:${input.key}:${windowSlot}`;

    let existing = localBuckets.get(redisKey);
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
        existing = { count: 1, remoteBase: 0, dirty: 1, resetAt, windowSeconds };
        localBuckets.set(redisKey, existing);
    } else {
        existing.count += 1;
        existing.dirty += 1;
    }

    if (process.env.NODE_ENV === "production") {
        dirtyBuckets.add(redisKey);
        if (existing.dirty >= BATCH_IMMEDIATE_THRESHOLD) {
            flushDirtyBuckets();
        } else {
            scheduleBatchFlush();
        }
    }

    const effective = existing.count + existing.remoteBase;
    return {
        allowed: effective <= input.limit,
        remaining: Math.max(0, input.limit - effective),
        retryAfterSeconds,
    };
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
    if (input.bucket === "public" && process.env.NODE_ENV === "production") {
        return consumePublicRateLimitFast(input);
    }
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
        localBuckets.set(redisKey, {
            count: 1,
            remoteBase: 0,
            dirty: 0,
            resetAt,
            windowSeconds: input.windowSeconds,
        });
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
        const result =
            options.bucket === "public" && process.env.NODE_ENV === "production"
                ? consumePublicRateLimitFast({ bucket: options.bucket, key, limit, windowSeconds })
                : await consumeRateLimit({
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
    dirtyBuckets.clear();
    if (globalForRateLimit.__betterApiv3RateLimitTimer) {
        clearTimeout(globalForRateLimit.__betterApiv3RateLimitTimer);
        globalForRateLimit.__betterApiv3RateLimitTimer = null;
    }
}
