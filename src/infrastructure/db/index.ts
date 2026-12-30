import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { AsyncLocalStorage } from "node:async_hooks";
import { Pool, type PoolClient } from "pg";

import { getConfig, getEnv } from "../config";
import { getLogger } from "../http/logger";
import * as schema from "./schema";

export type Database = NodePgDatabase<typeof schema>;

type PoolName = "ordinary" | "public" | "emergency";
const shared = globalThis as typeof globalThis & {
    __betterDbScope?: AsyncLocalStorage<PoolName>;
    __betterWebPools?: Map<PoolName, Pool>;
    __betterWebIsolation?: boolean;
};
const scope = (shared.__betterDbScope ??= new AsyncLocalStorage<PoolName>());
const pools = (shared.__betterWebPools ??= new Map<PoolName, Pool>());

export function enableWebDatabaseIsolation() {
    if (pools.size) {
        throw new Error("Select web pool limits before opening database connections");
    }
    shared.__betterWebIsolation = true;
}

export function databaseBudget(total: number) {
    if (total < 3) {
        return { ordinary: total, public: 0, emergency: 0 };
    }
    const emergency = total >= 10 ? 2 : 1;
    const reads = Math.floor(total / 2);
    return { ordinary: total - reads - emergency, public: reads, emergency };
}

export function inDatabaseScope<T>(name: PoolName, run: () => T) {
    return scope.run(name, run);
}

const databases = new WeakMap<Pool, Database>();

export function createPool(
    connectionString: string,
    max = getConfig().database.poolSize,
    urgent = false,
): Pool {
    const settings = getConfig();
    const pool = new Pool({
        connectionString,
        max,
        ...(urgent ? { lock_timeout: 750 } : {}),
        idleTimeoutMillis: 30_000,
        connectionTimeoutMillis: 5_000,
        statement_timeout: settings.database.statementTimeout,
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
    const { DATABASE_URL } = getEnv();
    const { poolSize } = getConfig().database;
    const name =
        shared.__betterWebIsolation && poolSize >= 3
            ? (scope.getStore() ?? "ordinary")
            : "ordinary";
    let pool = pools.get(name);
    if (!pool) {
        const max = shared.__betterWebIsolation ? databaseBudget(poolSize)[name] : poolSize;
        pool = createPool(DATABASE_URL, max, name === "emergency");
        pools.set(name, pool);
    }
    return pool;
}

export function getPoolStats() {
    const stats = { total: 0, idle: 0, waiting: 0 };
    for (const pool of pools.values()) {
        stats.total += pool.totalCount;
        stats.idle += pool.idleCount;
        stats.waiting += pool.waitingCount;
    }
    return stats;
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
    const opened = [...pools.values()];
    pools.clear();
    await Promise.all(opened.map((pool) => pool.end()));
}
