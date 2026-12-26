import { getRedis } from "@/infrastructure/redis";
import type Redis from "ioredis";

import { HeartbeatReceiptSchema, HeartbeatSchema } from "./schemas";

const storedHeartbeat = HeartbeatReceiptSchema.extend({
    status: HeartbeatSchema.shape.status,
    reason: HeartbeatSchema.shape.reason.unwrap().nullable(),
}).refine((value) => Date.parse(value.observedAt) < Date.parse(value.validUntil));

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
                const heartbeat = storedHeartbeat.safeParse(JSON.parse(value));
                if (heartbeat.success) {
                    result.set(serviceId, heartbeat.data);
                }
            } catch {
                // Ignore malformed heartbeat values; the service becomes unknown.
            }
        });
        return result;
    }

    async delete(serviceId: string): Promise<void> {
        await this.redis.del(heartbeatKey(serviceId));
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
