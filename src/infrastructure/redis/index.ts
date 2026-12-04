import { getEnv } from "@/infrastructure/env";
import { getLogger } from "@/infrastructure/http/logger";
import Redis from "ioredis";

let client: Redis | null | undefined;

export function getRedis(): Redis | null {
    if (client !== undefined) {
        return client;
    }

    const redisUrl = getEnv().REDIS_URL;
    if (!redisUrl) {
        client = null;
        return client;
    }

    client = new Redis(redisUrl, {
        connectTimeout: 2_000,
        enableOfflineQueue: false,
        maxRetriesPerRequest: 1,
    });

    client.on("error", (error) => {
        getLogger().warn({ err: error }, "redis connection error");
    });

    return client;
}

export async function closeRedis(): Promise<void> {
    if (!client) {
        client = undefined;
        return;
    }

    await client.quit().catch(() => undefined);
    client = undefined;
}
