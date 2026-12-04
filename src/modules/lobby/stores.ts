import { getRedis } from "@/infrastructure/redis";
import type Redis from "ioredis";

export type HeartbeatStatus = "operational" | "degraded" | "unavailable";

export type HeartbeatRecord = {
    status: HeartbeatStatus;
    reason: string | null;
    observedAt: string;
    validUntil: string;
};

export interface HeartbeatStore {
    set(serviceId: string, heartbeat: HeartbeatRecord, ttlSeconds: number): Promise<void>;

    getMany(serviceIds: string[]): Promise<Map<string, HeartbeatRecord>>;

    delete(serviceId: string): Promise<void>;

    isAvailable(): Promise<boolean>;
}

function heartbeatKey(serviceId: string): string {
    return `lobby:heartbeat:${serviceId}`;
}

export class RedisHeartbeatStore implements HeartbeatStore {
    constructor(private readonly redis: Redis) {
    }

    async set(serviceId: string, heartbeat: HeartbeatRecord, ttlSeconds: number): Promise<void> {
        await this.redis.set(
            heartbeatKey(serviceId),
            JSON.stringify(heartbeat),
            "EX",
            Math.max(1, ttlSeconds),
        );
    }

    async getMany(serviceIds: string[]): Promise<Map<string, HeartbeatRecord>> {
        const result = new Map<string, HeartbeatRecord>();
        if (serviceIds.length === 0) {
            return result;
        }

        const values = await this.redis.mget(serviceIds.map(heartbeatKey));
        serviceIds.forEach((serviceId, index) => {
            const value = values[index];
            if (!value) {
                return;
            }
            try {
                result.set(serviceId, JSON.parse(value) as HeartbeatRecord);
            } catch {
                // Ignore malformed heartbeat values; the service becomes unknown.
            }
        });
        return result;
    }

    async delete(serviceId: string): Promise<void> {
        await this.redis.del(heartbeatKey(serviceId));
    }

    async isAvailable(): Promise<boolean> {
        try {
            await this.redis.ping();
            return true;
        } catch {
            return false;
        }
    }
}

type MemoryEntry = {
    heartbeat: HeartbeatRecord;
    expiresAt: number;
};

export class MemoryHeartbeatStore implements HeartbeatStore {
    private readonly entries = new Map<string, MemoryEntry>();

    async set(serviceId: string, heartbeat: HeartbeatRecord, ttlSeconds: number): Promise<void> {
        this.entries.set(serviceId, {
            heartbeat,
            expiresAt: Date.now() + Math.max(1, ttlSeconds) * 1000,
        });
    }

    async getMany(serviceIds: string[]): Promise<Map<string, HeartbeatRecord>> {
        const result = new Map<string, HeartbeatRecord>();
        const now = Date.now();
        for (const serviceId of serviceIds) {
            const entry = this.entries.get(serviceId);
            if (!entry) {
                continue;
            }
            if (entry.expiresAt <= now) {
                this.entries.delete(serviceId);
                continue;
            }
            result.set(serviceId, entry.heartbeat);
        }
        return result;
    }

    async delete(serviceId: string): Promise<void> {
        this.entries.delete(serviceId);
    }

    async isAvailable(): Promise<boolean> {
        return true;
    }
}

const unavailableStore: HeartbeatStore = {
    async set() {
        throw new Error("Heartbeat store unavailable");
    },
    async getMany() {
        throw new Error("Heartbeat store unavailable");
    },
    async delete() {
        // no-op
    },
    async isAvailable() {
        return false;
    },
};

let store: HeartbeatStore | undefined;

export function getHeartbeatStore(): HeartbeatStore {
    if (store) {
        return store;
    }

    if (process.env.NODE_ENV === "test") {
        store = new MemoryHeartbeatStore();
        return store;
    }

    const redis = getRedis();
    store = redis
        ? new RedisHeartbeatStore(redis)
        : unavailableStore;
    return store;
}

export function resetHeartbeatStoreForTests(): void {
    store = undefined;
}

export function setHeartbeatStoreForTests(next: HeartbeatStore): void {
    store = next;
}
