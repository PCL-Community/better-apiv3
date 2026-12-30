import * as schema from "@/infrastructure/db/schema";
import { getTestDatabaseUrl } from "@/infrastructure/config";

import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { pathToFileURL } from "node:url";
import { Client } from "pg";

export async function resetTestDatabase(): Promise<void> {
    const connectionString = getTestDatabaseUrl();
    const client = new Client({ connectionString });
    await client.connect();

    try {
        await client.query("DROP SCHEMA IF EXISTS drizzle CASCADE");
        await client.query("DROP SCHEMA IF EXISTS public CASCADE");
        await client.query("CREATE SCHEMA public");
        const db = drizzle({ client, schema });
        await migrate(db, { migrationsFolder: "./drizzle" });
    } finally {
        await client.end();
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    resetTestDatabase()
        .then(() => {
            console.log("Test database reset and migrated.");
        })
        .catch((error) => {
            console.error(error);
            process.exit(1);
        });
}
