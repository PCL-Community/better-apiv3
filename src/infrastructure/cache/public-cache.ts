import { getConfig } from "@/infrastructure/config";
import { AdmissionQueue } from "@/infrastructure/http/admission";
import { ApiError } from "@/infrastructure/http/errors";
import { getLogger } from "@/infrastructure/http/logger";
import { getMetrics } from "@/infrastructure/metrics";
import { getRedis } from "@/infrastructure/redis";
import { DrizzleQueryError } from "drizzle-orm";

type CacheEnvelope<T> = {
    value: T;
    softExpiresAt: number;
    hardExpiresAt: number;
};

type L1Entry = {
    payload: string | Record<string, unknown>;
    softExpiresAt: number;
    hardExpiresAt: number;
    sizeBytes: number;
};

const MAX_L1_ENTRIES = 500;
const MAX_L1_BYTES = 32 * 1024 * 1024;
const REMOTE_NS_TTL_MS = 500;

type InvalidationListener = (namespaceKey: string | null) => void;
const invalidationListeners = new Set<InvalidationListener>();

export function onPublicCacheInvalidate(listener: InvalidationListener): () => void {
    invalidationListeners.add(listener);
    return () => invalidationListeners.delete(listener);
}

function notifyInvalidate(namespaceKey: string | null): void {
    for (const listener of invalidationListeners) {
        listener(namespaceKey);
    }
}

class PublicL1Cache {
    readonly localNamespaceVersions = new Map<string, number>();
    readonly remoteNamespaceCache = new Map<string, { value: string; until: number }>();
    readonly pendingVersions = new Map<string, Promise<string | null>>();
    private readonly store = new Map<string, L1Entry>();
    private totalBytes = 0;

    get<T>(key: string): CacheEnvelope<T> | null {
        const entry = this.store.get(key);
        if (!entry) {
            return null;
        }
        if (Date.now() > entry.hardExpiresAt) {
            this.delete(key);
            return null;
        }
        // Touch for LRU ordering
        this.store.delete(key);
        this.store.set(key, entry);
        return {
            value: (typeof entry.payload === "string"
                ? JSON.parse(entry.payload)
                : { ...entry.payload }) as T,
            softExpiresAt: entry.softExpiresAt,
            hardExpiresAt: entry.hardExpiresAt,
        };
    }

    set<T>(key: string, { value, softExpiresAt, hardExpiresAt }: CacheEnvelope<T>): void {
        const serialized = JSON.stringify(value);
        const sizeBytes = Buffer.byteLength(serialized, "utf8");
        if (sizeBytes > 4 * 1024 * 1024) {
            return;
        }

        this.delete(key);
        while (
            this.store.size >= MAX_L1_ENTRIES
            || (this.totalBytes + sizeBytes > MAX_L1_BYTES && this.store.size > 0)
        ) {
            const oldestKey = this.store.keys().next().value;
            if (!oldestKey) {
                break;
            }
            this.delete(oldestKey);
        }

        const snapshot = JSON.parse(serialized);
        const flat =
            snapshot !== null
            && typeof snapshot === "object"
            && !Array.isArray(snapshot)
            && Object.values(snapshot).every((item) => item === null || typeof item !== "object");
        this.store.set(key, {
            payload: flat ? snapshot : serialized,
            softExpiresAt,
            hardExpiresAt,
            sizeBytes,
        });
        this.totalBytes += sizeBytes;
    }

    delete(key: string): void {
        const existing = this.store.get(key);
        if (existing) {
            this.totalBytes -= existing.sizeBytes;
            this.store.delete(key);
        }
    }

    deleteByPrefix(prefix: string): void {
        for (const key of Array.from(this.store.keys())) {
            if (key.startsWith(prefix)) {
                this.delete(key);
            }
        }
    }

    clear(): void {
        this.store.clear();
        this.remoteNamespaceCache.clear();
        this.totalBytes = 0;
    }
}

const globalForCache = globalThis as typeof globalThis & {
    __betterApiv3PublicCache?: PublicL1Cache;
};

function getL1(): PublicL1Cache {
    if (!globalForCache.__betterApiv3PublicCache) {
        globalForCache.__betterApiv3PublicCache = new PublicL1Cache();
    }
    return globalForCache.__betterApiv3PublicCache;
}

function getActiveRedis() {
    if (process.env.NODE_ENV === "test") {
        return null;
    }
    return getRedis();
}

export function isTransientInfraError(error: unknown): boolean {
    if (error instanceof DrizzleQueryError) {
        error = error.cause;
    }
    if (!(error instanceof Error) || error instanceof ApiError) {
        return false;
    }
    const message = error.message.toLowerCase();
    const code = (error as { code?: string }).code ?? "";
    return (
        code === "ECONNREFUSED"
        || code === "ETIMEDOUT"
        || code === "ECONNRESET"
        || code === "57P01"
        || code === "57P02"
        || code === "57P03"
        || code === "08000"
        || code === "08003"
        || code === "08006"
        || message.includes("connection terminated")
        || message.includes("timeout exceeded")
        || message.includes("connect econnrefused")
    );
}

type CacheRequest<T> = {
    kind: string;
    key: string;
    ttlSeconds: number;
    staleGraceSeconds?: number;
    cacheable?: boolean;
    loader: () => Promise<T>;
    isUsable?: (value: T) => boolean;
};

type CacheResult<T> = { value: T; stale: boolean };

const queues = globalThis as typeof globalThis & { __betterCacheLoads?: AdmissionQueue };
function loadQueue() {
    const limit = getConfig().cache.maxConcurrentLoads;
    return (queues.__betterCacheLoads ??= new AdmissionQueue("cache_load", limit, limit * 2, 150));
}

const pendingLoads = new Map<string, Promise<CacheResult<unknown>>>();

export async function getOrLoadCached<T>(input: CacheRequest<T>): Promise<CacheResult<T>> {
    const metrics = getMetrics();
    const l1 = getL1();
    const now = Date.now();

    const l1Hit = input.cacheable === false ? null : l1.get<T>(input.key);
    if (l1Hit && now <= l1Hit.softExpiresAt && input.isUsable?.(l1Hit.value) !== false) {
        metrics.publicCacheRequestsTotal.inc({ kind: input.kind, outcome: "hit_l1" });
        return { value: l1Hit.value, stale: false };
    }

    const pendingKey = input.cacheable === false ? `bypass:${input.key}` : input.key;
    const pending = pendingLoads.get(pendingKey);
    if (pending) {
        metrics.publicCacheRequestsTotal.inc({ kind: input.kind, outcome: "coalesced" });
        return pending as Promise<CacheResult<T>>;
    }
    const load = loadPublicValue(input, l1Hit).finally(() => pendingLoads.delete(pendingKey));
    pendingLoads.set(pendingKey, load);
    return load;
}

async function loadPublicValue<T>(
    input: CacheRequest<T>,
    stale: CacheEnvelope<T> | null,
): Promise<CacheResult<T>> {
    const metrics = getMetrics();
    const l1 = getL1();
    const graceSeconds = input.staleGraceSeconds ?? getConfig().cache.staleGrace;
    const redis = input.cacheable === false ? null : getActiveRedis();
    if (redis) {
        try {
            const raw = await redis.get(input.key);
            if (raw) {
                const parsed = JSON.parse(raw) as CacheEnvelope<T>;
                const now = Date.now();
                if (now <= parsed.softExpiresAt && input.isUsable?.(parsed.value) !== false) {
                    l1.set(input.key, parsed);
                    metrics.publicCacheRequestsTotal.inc({ kind: input.kind, outcome: "hit_l2" });
                    return { value: parsed.value, stale: false };
                }
                if (
                    now
                        <= Math.min(
                            parsed.hardExpiresAt,
                            parsed.softExpiresAt + graceSeconds * 1000,
                        )
                    && input.isUsable?.(parsed.value) !== false
                ) {
                    stale = parsed;
                }
            }
        } catch (error) {
            getLogger().warn({ err: error, key: input.key }, "public cache redis read failed");
        }
    }

    metrics.publicCacheRequestsTotal.inc({ kind: input.kind, outcome: "miss" });
    try {
        let fresh = await loadQueue().run(input.loader);
        if (input.isUsable?.(fresh) === false) {
            fresh = await loadQueue().run(input.loader);
            if (!input.isUsable(fresh)) {
                throw ApiError.unavailable("CACHE_VALUE_EXPIRED", "内容已过期，请稍后重试");
            }
        }
        if (input.cacheable === false) {
            return { value: fresh, stale: false };
        }
        const effectiveTtl = Math.max(1, input.ttlSeconds);
        const softExpiresAt = Date.now() + effectiveTtl * 1000;
        const envelope: CacheEnvelope<T> = {
            value: fresh,
            softExpiresAt,
            hardExpiresAt: softExpiresAt + graceSeconds * 1000,
        };
        l1.set(input.key, envelope);
        if (redis) {
            await redis
                .set(input.key, JSON.stringify(envelope), "EX", effectiveTtl + graceSeconds)
                .catch((error) => {
                    getLogger().warn(
                        { err: error, key: input.key },
                        "public cache redis write failed",
                    );
                });
        }
        if (input.isUsable?.(fresh) === false) {
            throw ApiError.unavailable("CACHE_VALUE_EXPIRED", "内容已过期，请稍后重试");
        }
        return { value: fresh, stale: false };
    } catch (error) {
        if (
            stale
            && Date.now() <= stale.hardExpiresAt
            && input.isUsable?.(stale.value) !== false
            && (isTransientInfraError(error)
                || (error instanceof ApiError && error.code === "CAPACITY_EXCEEDED"))
        ) {
            metrics.publicCacheRequestsTotal.inc({ kind: input.kind, outcome: "stale_fallback" });
            getLogger().warn(
                { err: error, key: input.key },
                "serving stale cached public response during backend outage",
            );
            return { value: stale.value, stale: true };
        }
        throw error;
    }
}

export async function getNamespaceVersion(namespaceKey: string): Promise<string | null> {
    const { localNamespaceVersions, remoteNamespaceCache, pendingVersions } = getL1();
    const localVersion = localNamespaceVersions.get(namespaceKey) ?? 0;
    const redis = getActiveRedis();
    if (!redis) {
        return `l${localVersion}`;
    }
    const key = `${namespaceKey}:${localVersion}`;
    if (process.env.NODE_ENV === "production") {
        const cached = remoteNamespaceCache.get(key);
        if (cached && Date.now() < cached.until) {
            return cached.value;
        }
    }
    let version = pendingVersions.get(key);
    if (!version) {
        version = redis
            .get(namespaceKey)
            .then((remote) => {
                const resolved = `${remote ?? "0"}:${localVersion}`;
                if (process.env.NODE_ENV === "production") {
                    remoteNamespaceCache.set(key, {
                        value: resolved,
                        until: Date.now() + REMOTE_NS_TTL_MS,
                    });
                }
                return resolved;
            })
            .catch(() => null)
            .finally(() => {
                if (pendingVersions.get(key) === version) {
                    pendingVersions.delete(key);
                }
            });
        pendingVersions.set(key, version);
    }
    return version;
}

export async function bumpNamespaceVersion(
    namespaceKey: string,
    localPrefix: string,
): Promise<void> {
    const cache = getL1();
    const { localNamespaceVersions, remoteNamespaceCache, pendingVersions } = cache;
    const nextLocal = (localNamespaceVersions.get(namespaceKey) ?? 0) + 1;
    localNamespaceVersions.set(namespaceKey, nextLocal);
    for (const k of remoteNamespaceCache.keys()) {
        if (k.startsWith(`${namespaceKey}:`)) {
            remoteNamespaceCache.delete(k);
        }
    }
    cache.deleteByPrefix(localPrefix);
    notifyInvalidate(namespaceKey);
    const redis = getActiveRedis();
    if (!redis) {
        return;
    }
    try {
        await redis.incr(namespaceKey);
    } catch (error) {
        getLogger().warn({ err: error, namespaceKey }, "failed to bump cache namespace version");
    } finally {
        pendingVersions.delete(`${namespaceKey}:${nextLocal}`);
    }
}

export async function invalidateChannelHeadCache(input: {
    orgSlug: string;
    projectSlug: string;
    channelSlug?: string;
}): Promise<void> {
    const ns = `pub:ns:head:${input.orgSlug}:${input.projectSlug}`;
    const prefix = input.channelSlug
        ? `pub:head:${input.orgSlug}:${input.projectSlug}:${input.channelSlug}:`
        : `pub:head:${input.orgSlug}:${input.projectSlug}:`;
    await bumpNamespaceVersion(ns, prefix);
}

export async function invalidateChannelManifestCache(input: {
    orgSlug: string;
    projectSlug: string;
    channelSlug?: string;
}): Promise<void> {
    const ns = `pub:ns:manifest:${input.orgSlug}:${input.projectSlug}`;
    const prefix = input.channelSlug
        ? `pub:manifest:ptr:${input.orgSlug}:${input.projectSlug}:${input.channelSlug}:`
        : `pub:manifest:ptr:${input.orgSlug}:${input.projectSlug}:`;
    await bumpNamespaceVersion(ns, prefix);
}

export async function invalidateChannelSparkleCache(input: {
    orgSlug: string;
    projectSlug: string;
    channelSlug?: string;
}): Promise<void> {
    const ns = `pub:ns:sparkle:${input.orgSlug}:${input.projectSlug}`;
    const prefix = input.channelSlug
        ? `pub:sparkle:ptr:${input.orgSlug}:${input.projectSlug}:${input.channelSlug}:`
        : `pub:sparkle:ptr:${input.orgSlug}:${input.projectSlug}:`;
    await bumpNamespaceVersion(ns, prefix);
}

export async function invalidateChannelRepoCache(input: {
    orgSlug: string;
    projectSlug: string;
    channelSlug?: string;
}): Promise<void> {
    const ns = `pub:ns:repo:${input.orgSlug}:${input.projectSlug}`;
    const prefix = input.channelSlug
        ? `pub:repo:${input.orgSlug}:${input.projectSlug}:${input.channelSlug}:`
        : `pub:repo:${input.orgSlug}:${input.projectSlug}:`;
    await bumpNamespaceVersion(ns, prefix);
}

export async function invalidateProjectAnnouncementsCache(projectId: string): Promise<void> {
    await bumpNamespaceVersion(`pub:ns:ann:${projectId}`, `pub:ann:${projectId}:`);
}

export async function invalidateReleaseNotesCache(releaseId: string): Promise<void> {
    await bumpNamespaceVersion(`pub:ns:notes:${releaseId}`, `pub:notes:${releaseId}:`);
}

export function clearPublicL1Cache(): void {
    getL1().clear();
    notifyInvalidate(null);
}
