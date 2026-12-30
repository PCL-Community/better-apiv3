import { getEnv } from "@/infrastructure/config";
import { getLogger } from "@/infrastructure/http/logger";
import Redis from "ioredis";

const globalForRedis = globalThis as typeof globalThis & {
    __betterApiv3Redis?: Redis | null;
};

export function getRedis(): Redis | null {
    const client = globalForRedis.__betterApiv3Redis;
    if (client !== undefined) {
        return client;
    }

    const redisUrl = getEnv().REDIS_URL;
    if (!redisUrl) {
        globalForRedis.__betterApiv3Redis = null;
        return null;
    }

    const connection = new Redis(redisUrl, {
        connectTimeout: 2_000,
        commandTimeout: 1_500,
        socketTimeout: 3_000,
        maxRetriesPerRequest: 1,
    });

    globalForRedis.__betterApiv3Redis = connection;
    connection.once("ready", () => {
        connection.options.enableOfflineQueue = false;
    });
    connection.on("error", (error) => {
        getLogger().warn({ err: error }, "redis connection error");
    });

    return connection;
}

export async function closeRedis(): Promise<void> {
    const client = globalForRedis.__betterApiv3Redis;
    globalForRedis.__betterApiv3Redis = undefined;
    await client?.quit().catch(() => undefined);
}
