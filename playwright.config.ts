import { defineConfig, devices } from "@playwright/test";
import { config as loadEnv } from "dotenv";
import { existsSync } from "node:fs";

loadEnv({ path: ".env.local", quiet: true });

const port = 3100;
const localChromium = process.env.PLAYWRIGHT_CHROMIUM_PATH ?? "/usr/bin/chromium-browser";
const executablePath = existsSync(localChromium)
    ? localChromium
    : undefined;
const testDatabaseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;

if (!testDatabaseUrl) {
    throw new Error("TEST_DATABASE_URL or DATABASE_URL is required for E2E tests");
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
            reuseExistingServer: !process.env.CI,
            timeout: 120_000,
            env: {
                ...process.env,
                DATABASE_URL: testDatabaseUrl,
                TEST_DATABASE_URL: testDatabaseUrl,
                APP_ORIGIN: `http://localhost:${port}`,
                BETTER_AUTH_URL: `http://localhost:${port}`,
                E2E_AUTH_BYPASS: "1",
                NEXT_DIST_DIR: ".next-e2e",
            },
        },
    },
);
