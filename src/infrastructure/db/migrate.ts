import { migrate } from "drizzle-orm/node-postgres/migrator";

import { closeDatabase, getDb } from "./index";

async function run() {
    const db = getDb();
    console.log("Applying database migrations...");
    await migrate(db, { migrationsFolder: "./drizzle" });
    console.log("Database migrations applied.");
    await closeDatabase();
}

run().catch(async (error) => {
    console.error(error);
    await closeDatabase();
    process.exit(1);
});
