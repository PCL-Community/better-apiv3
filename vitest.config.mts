import { config } from "dotenv";
import { resolve } from "node:path";
import { configDefaults, defineConfig } from "vitest/config";

config({ path: ".env.local", quiet: true });

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
if (!testDatabaseUrl) {
    throw new Error(
        "TEST_DATABASE_URL is required for tests (refusing to fall back to DATABASE_URL)",
    );
}
const testDbName = new URL(testDatabaseUrl).pathname.replace(/^\/+/, "");
if (!/(^|[_-])test($|[_-])/i.test(testDbName)) {
    throw new Error(`Refusing to run tests against non-test database "${testDbName}"`);
}
process.env.DATABASE_URL = testDatabaseUrl;
process.env.APIV3_CONFIG_FILE = resolve("tests/fixtures/vitest.yaml");

export default defineConfig({
    resolve: {
        tsconfigPaths: true,
    },
    test: {
        environment: "node",
        globals: true,
        exclude: [...configDefaults.exclude, "tests/e2e/**", "signer/tests/**"],
        fileParallelism: false,
        globalSetup: ["./tests/global-setup.ts"],
        env: {
            NODE_ENV: "test",
            DATABASE_URL: testDatabaseUrl,
            S3_PUBLIC_BASE_URL: process.env.S3_PUBLIC_BASE_URL || "https://cdn.test",
        },
        testTimeout: 20_000,
        hookTimeout: 30_000,
    },
});
