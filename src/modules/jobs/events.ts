import { getE2ESession } from "@/infrastructure/auth/e2e";
import { isSessionAbsoluteExpired } from "@/infrastructure/auth/session";
import { getDb } from "@/infrastructure/db";
import { session } from "@/infrastructure/db/schema";
import { and, eq, gt } from "drizzle-orm";
import { getConfig, getEnv } from "@/infrastructure/config";
import { ApiError } from "@/infrastructure/http/errors";
import { getLogger } from "@/infrastructure/http/logger";
import { getMetrics } from "@/infrastructure/metrics";
import { getRedis } from "@/infrastructure/redis";
import Redis from "ioredis";

const JOB_EVENTS_CHANNEL = "apiv3:jobs:events";

type Listener = () => void;

type JobEventBusState = {
    listeners: Map<string, Set<Listener>>;
    subscriber: Redis | null;
    subscriberInitializing: boolean;
    globalConnections: number;
    userConnections: Map<string, number>;
};

const globalForJobEvents = globalThis as typeof globalThis & {
    __betterApiv3JobEvents?: JobEventBusState;
};

function getState(): JobEventBusState {
    if (!globalForJobEvents.__betterApiv3JobEvents) {
        globalForJobEvents.__betterApiv3JobEvents = {
            listeners: new Map(),
            subscriber: null,
            subscriberInitializing: false,
            globalConnections: 0,
            userConnections: new Map(),
        };
    }
    return globalForJobEvents.__betterApiv3JobEvents;
}

function notifyLocalListeners(jobId: string): void {
    const set = getState().listeners.get(jobId);
    if (!set) {
        return;
    }
    for (const listener of set) {
        try {
            listener();
        } catch {
            // ignore individual listener errors
        }
    }
}

function ensureRedisSubscriber(): void {
    if (process.env.NODE_ENV === "test") {
        return;
    }
    const state = getState();
    if (state.subscriber || state.subscriberInitializing) {
        return;
    }
    const redisUrl = getEnv().REDIS_URL;
    if (!redisUrl) {
        return;
    }

    state.subscriberInitializing = true;
    const sub = new Redis(redisUrl, {
        connectTimeout: 2_000,
        maxRetriesPerRequest: null,
    });
    sub.on("error", (error) => {
        getLogger().warn({ err: error }, "job events redis subscriber error");
    });
    sub.on("message", (channel, message) => {
        if (channel === JOB_EVENTS_CHANNEL && message) {
            notifyLocalListeners(message);
        }
    });
    sub.subscribe(JOB_EVENTS_CHANNEL).catch((error) => {
        getLogger().warn({ err: error }, "failed to subscribe job events channel");
    });
    state.subscriber = sub;
    state.subscriberInitializing = false;
}

export function publishJobUpdate(jobId: string): void {
    notifyLocalListeners(jobId);
    if (process.env.NODE_ENV === "test") {
        return;
    }
    const redis = getRedis();
    if (!redis) {
        return;
    }
    void redis.publish(JOB_EVENTS_CHANNEL, jobId).catch((error) => {
        getLogger().warn({ err: error, jobId }, "failed to publish job update event");
    });
}

export function subscribeJobEvents(jobId: string, onEvent: Listener): () => void {
    ensureRedisSubscriber();
    const state = getState();
    let set = state.listeners.get(jobId);
    if (!set) {
        set = new Set();
        state.listeners.set(jobId, set);
    }
    set.add(onEvent);

    return () => {
        const current = state.listeners.get(jobId);
        if (!current) {
            return;
        }
        current.delete(onEvent);
        if (current.size === 0) {
            state.listeners.delete(jobId);
        }
    };
}

export function acquireSseSlot(userId: string): () => void {
    const settings = getConfig();
    const state = getState();
    const currentUser = state.userConnections.get(userId) ?? 0;

    if (
        state.globalConnections >= settings.events.maxConnections
        || currentUser >= settings.events.maxConnectionsPerUser
    ) {
        throw ApiError.tooManyRequests("实时事件连接数已达上限，请稍后重试", 5);
    }

    state.globalConnections += 1;
    state.userConnections.set(userId, currentUser + 1);
    getMetrics().sseActiveConnections.set(state.globalConnections);

    let released = false;
    return () => {
        if (released) {
            return;
        }
        released = true;
        state.globalConnections = Math.max(0, state.globalConnections - 1);
        const count = (state.userConnections.get(userId) ?? 1) - 1;
        if (count <= 0) {
            state.userConnections.delete(userId);
        } else {
            state.userConnections.set(userId, count);
        }
        getMetrics().sseActiveConnections.set(state.globalConnections);
    };
}

export async function closeJobEventSubscriber(): Promise<void> {
    const state = getState();
    if (!state.subscriber) {
        return;
    }
    const sub = state.subscriber;
    state.subscriber = null;
    await sub.quit().catch(() => undefined);
}

const checkingSessions = new Map<string, Promise<boolean>>();

export function isLiveSession(userId: string, sessionId: string) {
    const key = JSON.stringify([userId, sessionId]);
    const active = checkingSessions.get(key);
    if (active) {
        return active;
    }
    const e2e = getE2ESession();
    if (e2e?.user.id === userId && e2e.session.id === sessionId) {
        return Promise.resolve(true);
    }
    const check = getDb()
        .select({ createdAt: session.createdAt })
        .from(session)
        .where(
            and(
                eq(session.id, sessionId),
                eq(session.userId, userId),
                gt(session.expiresAt, new Date()),
            ),
        )
        .then(([current]) => !!current && !isSessionAbsoluteExpired(current))
        .finally(() => checkingSessions.delete(key));
    checkingSessions.set(key, check);
    return check;
}
