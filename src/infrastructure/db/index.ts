import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool, type PoolClient } from "pg";

import { getEnv } from "../env";
import { getLogger } from "../http/logger";
import * as schema from "./schema";

export type Database = NodePgDatabase<typeof schema>;

const globalForDb = globalThis as typeof globalThis & {
    __betterApiv3Pool?: Pool;
};

const databases = new WeakMap<Pool, Database>();

export function createPool(connectionString: string): Pool {
    const env = getEnv();
    const pool = new Pool({
        connectionString,
        max: env.DB_POOL_MAX,
        idleTimeoutMillis: 30_000,
        connectionTimeoutMillis: 5_000,
        statement_timeout: env.DB_STATEMENT_TIMEOUT_MS,
    });
    pool.on("error", (error) => {
        getLogger().warn({ message: error.message }, "idle postgres connection lost");
    });
    return pool;
}

export function createDatabase(client: Pool | PoolClient): Database {
    return drizzle({ client, schema });
}

export function getPool(): Pool {
    if (!globalForDb.__betterApiv3Pool) {
        globalForDb.__betterApiv3Pool = createPool(getEnv().DATABASE_URL);
    }
    return globalForDb.__betterApiv3Pool;
}

export function getPoolStats(): { total: number; idle: number; waiting: number } {
    const pool = globalForDb.__betterApiv3Pool;
    if (!pool) {
        return { total: 0, idle: 0, waiting: 0 };
    }
    return {
        total: pool.totalCount,
        idle: pool.idleCount,
        waiting: pool.waitingCount,
    };
}

export function getDb(): Database {
    const pool = getPool();
    let db = databases.get(pool);
    if (!db) {
        db = createDatabase(pool);
        databases.set(pool, db);
    }
    return db;
}

export async function closeDatabase(): Promise<void> {
    const pool = globalForDb.__betterApiv3Pool;
    if (pool) {
        databases.delete(pool);
        globalForDb.__betterApiv3Pool = undefined;
        await pool.end();
    }
}
