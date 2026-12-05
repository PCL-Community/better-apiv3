import { config } from "dotenv";
import { configDefaults, defineConfig } from "vitest/config";

config({ path: ".env.local", quiet: true });

const testDatabaseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!testDatabaseUrl) {
    throw new Error("TEST_DATABASE_URL or DATABASE_URL is required for tests");
}
process.env.DATABASE_URL = testDatabaseUrl;

export default defineConfig({
    resolve: {
        tsconfigPaths: true,
    },
    test: {
        environment: "node",
        globals: true,
        exclude: [...configDefaults.exclude, "tests/e2e/**"],
        fileParallelism: false,
        globalSetup: ["./tests/global-setup.ts"],
        env: {
            NODE_ENV: "test",
            DATABASE_URL: testDatabaseUrl,
            S3_PUBLIC_BASE_URL: process.env.S3_PUBLIC_BASE_URL || "https://cdn.test",
            ENABLE_COMPAT_PROJECTION: "true",
        },
        testTimeout: 20_000,
        hookTimeout: 30_000,
    },
});
