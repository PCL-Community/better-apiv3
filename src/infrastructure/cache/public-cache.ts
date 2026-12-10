import { getEnv } from "@/infrastructure/env";
import { getLogger } from "@/infrastructure/http/logger";
import { getMetrics } from "@/infrastructure/metrics";
import { getRedis } from "@/infrastructure/redis";

type CacheEnvelope<T> = {
    value: T;
    softExpiresAt: number;
    hardExpiresAt: number;
};

type L1Entry = {
    serialized: string;
    softExpiresAt: number;
    hardExpiresAt: number;
    sizeBytes: number;
};

const MAX_L1_ENTRIES = 500;
const MAX_L1_BYTES = 32 * 1024 * 1024;

class PublicL1Cache {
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
            value: JSON.parse(entry.serialized) as T,
            softExpiresAt: entry.softExpiresAt,
            hardExpiresAt: entry.hardExpiresAt,
        };
    }

    set<T>(key: string, value: T, softTtlSeconds: number, hardGraceSeconds: number): void {
        const serialized = JSON.stringify(value);
        const sizeBytes = Buffer.byteLength(serialized, "utf8");
        if (sizeBytes > 4 * 1024 * 1024) {
            return;
        }
        const now = Date.now();
        const softExpiresAt = now + softTtlSeconds * 1000;
        const hardExpiresAt = softExpiresAt + hardGraceSeconds * 1000;

        this.delete(key);
        while (
            this.store.size >= MAX_L1_ENTRIES ||
            (
                this.totalBytes + sizeBytes > MAX_L1_BYTES && this.store.size > 0
            )
            ) {
            const oldestKey = this.store.keys().next().value;
            if (!oldestKey) {
                break;
            }
            this.delete(oldestKey);
        }

        this.store.set(key, { serialized, softExpiresAt, hardExpiresAt, sizeBytes });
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
    if (!(
        error instanceof Error
    )) {
        return false;
    }
    const message = error.message.toLowerCase();
    const code = (
                     error as { code?: string }
                 ).code ?? "";
    return (
        code === "ECONNREFUSED" ||
        code === "ETIMEDOUT" ||
        code === "ECONNRESET" ||
        code === "57P01" ||
        code === "57P02" ||
        code === "57P03" ||
        code === "08000" ||
        code === "08003" ||
        code === "08006" ||
        message.includes("connection terminated") ||
        message.includes("timeout exceeded") ||
        message.includes("connect econnrefused")
    );
}

export async function getOrLoadCached<T>(input: {
    kind: string;
    key: string;
    ttlSeconds: number;
    staleGraceSeconds?: number;
    loader: () => Promise<T>;
}): Promise<{ value: T; stale: boolean }> {
    const metrics = getMetrics();
    const l1 = getL1();
    const now = Date.now();
    const graceSeconds = input.staleGraceSeconds ?? getEnv().PUBLIC_CACHE_STALE_GRACE_SECONDS;

    // 1. Check L1
    let staleCandidate: T | null = null;
    const l1Hit = l1.get<T>(input.key);
    if (l1Hit) {
        if (now <= l1Hit.softExpiresAt) {
            metrics.publicCacheRequestsTotal.inc({ kind: input.kind, outcome: "hit_l1" });
            return { value: l1Hit.value, stale: false };
        }
        staleCandidate = l1Hit.value;
    }

    // 2. Check L2 Redis
    const redis = getActiveRedis();
    if (redis) {
        try {
            const raw = await redis.get(input.key);
            if (raw) {
                const parsed = JSON.parse(raw) as CacheEnvelope<T>;
                if (now <= parsed.softExpiresAt) {
                    const remainingSoft = Math.max(
                        1,
                        Math.ceil((
                                      parsed.softExpiresAt - now
                                  ) / 1000),
                    );
                    const remainingGrace = Math.max(
                        0,
                        Math.ceil((
                                      parsed.hardExpiresAt - parsed.softExpiresAt
                                  ) / 1000),
                    );
                    l1.set(input.key, parsed.value, remainingSoft, remainingGrace);
                    metrics.publicCacheRequestsTotal.inc({ kind: input.kind, outcome: "hit_l2" });
                    return { value: parsed.value, stale: false };
                }
                if (now <= parsed.hardExpiresAt && staleCandidate === null) {
                    staleCandidate = parsed.value;
                }
            }
        } catch (error) {
            getLogger().warn({ err: error, key: input.key }, "public cache redis read failed");
        }
    }

    // 3. Load from authoritative source (PostgreSQL / S3)
    metrics.publicCacheRequestsTotal.inc({ kind: input.kind, outcome: "miss" });
    try {
        const fresh = await input.loader();
        const effectiveTtl = Math.max(1, input.ttlSeconds);
        l1.set(input.key, fresh, effectiveTtl, graceSeconds);
        if (redis) {
            const envelope: CacheEnvelope<T> = {
                value: fresh,
                softExpiresAt: Date.now() + effectiveTtl * 1000,
                hardExpiresAt: Date.now() + (
                               effectiveTtl + graceSeconds
                ) * 1000,
            };
            await redis
                .set(input.key, JSON.stringify(envelope), "EX", effectiveTtl + graceSeconds)
                .catch((error) => {
                    getLogger().warn(
                        { err: error, key: input.key },
                        "public cache redis write failed",
                    );
                });
        }
        return { value: fresh, stale: false };
    } catch (error) {
        if (staleCandidate !== null && isTransientInfraError(error)) {
            metrics.publicCacheRequestsTotal.inc({ kind: input.kind, outcome: "stale_fallback" });
            getLogger().warn(
                { err: error, key: input.key },
                "serving stale cached public response during backend outage",
            );
            return { value: staleCandidate, stale: true };
        }
        throw error;
    }
}

const localNamespaceVersions = new Map<string, number>();

export async function getNamespaceVersion(namespaceKey: string): Promise<string> {
    const localVersion = localNamespaceVersions.get(namespaceKey) ?? 0;
    const redis = getActiveRedis();
    if (!redis) {
        return `l${localVersion}`;
    }
    try {
        const remote = (
                           await redis.get(namespaceKey)
                       ) ?? "0";
        return `${remote}:${localVersion}`;
    } catch {
        return `fallback:${localVersion}`;
    }
}

export async function bumpNamespaceVersion(
    namespaceKey: string,
    localPrefix: string,
): Promise<void> {
    const nextLocal = (
                          localNamespaceVersions.get(namespaceKey) ?? 0
                      ) + 1;
    localNamespaceVersions.set(namespaceKey, nextLocal);
    getL1().deleteByPrefix(localPrefix);
    const redis = getActiveRedis();
    if (!redis) {
        return;
    }
    try {
        await redis.incr(namespaceKey);
    } catch (error) {
        getLogger().warn({ err: error, namespaceKey }, "failed to bump cache namespace version");
    }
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
}
