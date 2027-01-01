import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localEnvironment } from "./env.ts";

test("local commands respect explicit exports and quoted dotenv values", () => {
    const directory = mkdtempSync(join(tmpdir(), "apiv3-env-"));
    try {
        writeFileSync(
            join(directory, ".env.local"),
            [
                "APIV3_DATABASE_URL=postgres://local/dev",
                "APIV3_GITHUB_SECRET=from-file",
                'export APIV3_CONFIG="settings #1.yaml" # local profile',
                "APIV3_METRICS_TOKEN='quoted=value#1'",
            ].join("\r\n"),
        );

        const env = localEnvironment(directory, {
            APIV3_DATABASE_URL: "postgres://isolated/test",
            APIV3_GITHUB_SECRET: "",
            APIV3_REDIS_URL: "redis://localhost:56380",
        });
        expect(env).toEqual({
            APIV3_CONFIG: "settings #1.yaml",
            APIV3_DATABASE_URL: "postgres://isolated/test",
            APIV3_GITHUB_SECRET: "",
            APIV3_METRICS_TOKEN: "quoted=value#1",
            APIV3_REDIS_URL: "redis://localhost:56380",
        });
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

test("an environment-only deployment works without a local file", () => {
    const directory = mkdtempSync(join(tmpdir(), "apiv3-env-"));
    try {
        const env = { APIV3_CONFIG: "/run/config.yaml" };
        expect(localEnvironment(directory, env)).toEqual(env);
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});
