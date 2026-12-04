import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

import { getEnv } from "../env";
import * as schema from "./schema";

export type Database = NodePgDatabase<typeof schema>;

const globalForDb = globalThis as typeof globalThis & {
    __betterApiv3Pool?: Pool;
};

export function createPool(connectionString: string): Pool {
    return new Pool({
        connectionString,
        max: 10,
        idleTimeoutMillis: 30_000,
        connectionTimeoutMillis: 5_000,
    });
}

export function createDatabase(pool: Pool): Database {
    return drizzle({ client: pool, schema });
}

export function getPool(): Pool {
    if (!globalForDb.__betterApiv3Pool) {
        globalForDb.__betterApiv3Pool = createPool(getEnv().DATABASE_URL);
    }
    return globalForDb.__betterApiv3Pool;
}

export function getDb(): Database {
    return createDatabase(getPool());
}

export async function closeDatabase(): Promise<void> {
    const pool = globalForDb.__betterApiv3Pool;
    if (pool) {
        await pool.end();
        globalForDb.__betterApiv3Pool = undefined;
    }
}
