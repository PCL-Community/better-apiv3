import { defineConfig, devices } from "@playwright/test";
import { config as loadEnv } from "dotenv";
import { existsSync } from "node:fs";

loadEnv({ path: ".env.local", quiet: true });

const port = 3100;
const localChromium = process.env.PLAYWRIGHT_CHROMIUM_PATH ?? "/usr/bin/chromium-browser";
const executablePath = existsSync(localChromium)
    ? localChromium
    : undefined;
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

if (!testDatabaseUrl) {
    throw new Error(
        "TEST_DATABASE_URL is required for E2E tests (refusing to fall back to DATABASE_URL)",
    );
}
const testDbName = new URL(testDatabaseUrl).pathname.replace(/^\/+/, "");
if (!/(^|[_-])test($|[_-])/i.test(testDbName)) {
    throw new Error(`Refusing to run E2E tests against non-test database "${testDbName}"`);
}

export default defineConfig(
    {
        testDir: "./tests/e2e",
        fullyParallel: false,
        workers: 1,
        timeout: 30_000,
        expect: { timeout: 10_000 },
        reporter: process.env.CI
            ? "github"
            : "list",
        use: {
            baseURL: `http://localhost:${port}`,
            locale: "zh-CN",
            trace: "retain-on-failure",
            launchOptions: executablePath
                ? { executablePath, args: ["--no-sandbox"] }
                : {},
        },
        projects: [
            {
                name: "chromium",
                use: { ...devices["Desktop Chrome"] },
            },
        ],
        webServer: {
            command: "bun run e2e:server",
            url: `http://localhost:${port}/login`,
            reuseExistingServer: process.env.E2E_REUSE_SERVER === "1" && !process.env.CI,
            timeout: 120_000,
            gracefulShutdown: {
                signal: "SIGTERM",
                timeout: 10_000,
            },
            env: {
                ...process.env,
                DATABASE_URL: testDatabaseUrl,
                TEST_DATABASE_URL: testDatabaseUrl,
                APP_ORIGIN: `http://localhost:${port}`,
                BETTER_AUTH_URL: `http://localhost:${port}`,
                E2E_AUTH_BYPASS: "1",
                NEXT_DIST_DIR: ".next-e2e",
                S3_PUBLIC_BASE_URL:
                    process.env.S3_PUBLIC_BASE_URL || "https://cdn.e2e.test",
                BSDIFF_PATH: process.env.BSDIFF_PATH || "bsdiff",
                BSPATCH_PATH: process.env.BSPATCH_PATH || "bspatch",
                ENABLE_COMPAT_PROJECTION: "true",
            },
        },
    },
);
