import { getEnv } from "@/infrastructure/config";
import { defineConfig } from "drizzle-kit";

export default defineConfig({
    schema: "./src/infrastructure/db/schema/index.ts",
    out: "./drizzle",
    dialect: "postgresql",
    dbCredentials: {
        url: getEnv().DATABASE_URL,
    },
    casing: "snake_case",
    verbose: true,
    strict: true,
});
