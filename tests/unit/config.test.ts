import { loadConfig, readSettings } from "@/infrastructure/config/loader";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

const env = {
    APP_ORIGIN: "https://app.example.test/",
    BETTER_AUTH_SECRET: "local-only-for-testing-configuration",
    DATABASE_URL: "postgres://127.0.0.1/config_test",
    REDIS_URL: "redis://127.0.0.1",
    GITHUB_CLIENT_ID: "example",
    GITHUB_CLIENT_SECRET: "local-test",
};
let cwd: string;

beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), "apiv3-config-"));
});

afterEach(() => {
    rmSync(cwd, { recursive: true, force: true });
});

function write(source: string, filename = "config.yaml") {
    writeFileSync(join(cwd, filename), source);
}

it("only defaults a missing implicit file and derives the auth URL from the app origin", () => {
    const web = loadConfig("web", env, cwd);
    expect(web.path).toBeUndefined();
    expect(web.env.BETTER_AUTH_URL).toBe("https://app.example.test");
    expect(web.config.database).toEqual({ poolSize: 20, statementTimeout: 10_000 });
    expect(web.config.rateLimit.enabled).toBe(true);
    expect(() => loadConfig("worker", { ...env, APIV3_CONFIG_FILE: "missing.yaml" }, cwd)).toThrow(
        /missing.yaml.*ENOENT/,
    );
    write("logging: { level: warn }");
    expect(loadConfig("worker", env, cwd).config.logging.level).toBe("warn");
});

it("selects the correct database budget, reads a partial file, and keeps deployment settings separate", () => {
    write("not: selected");
    write(
        `
database:
  web: {poolSize: 7, statementTimeout: 250ms}
  worker: {poolSize: 3, statementTimeout: 25s}
security:
  trustedProxies: ["::1", "127.0.0.1"]
  login: {allowedGitHubIds: [123, "456"]}
upload:
  maxFileSize: 1GiB
  reservedDiskSpace: 0B
  idleTimeout: 1m
  timeout: 2h
cache: {staleGrace: 0s}
distribution: {manifestExpiry: 48h}
rateLimit: {enabled: false}
`,
        "local.yaml",
    );
    const options = {
        ...env,
        APIV3_CONFIG_FILE: "local.yaml",
        BETTER_AUTH_URL: "https://auth.example.test/",
    };
    const web = loadConfig("web", options, cwd);
    expect(web.config).toMatchObject({
        database: { poolSize: 7, statementTimeout: 250 },
        security: {
            trustedProxies: ["::1", "127.0.0.1"],
            login: { allowedGitHubIds: ["123", "456"] },
        },
        rateLimit: { enabled: false, public: 300 },
        upload: { maxFileSize: 1073741824, reservedDiskSpace: 0, idleTimeout: 60, timeout: 7200 },
        distribution: { manifestExpiry: 2 },
        cache: { staleGrace: 0 },
    });
    expect(web.env.BETTER_AUTH_URL).toBe("https://auth.example.test");
    expect(loadConfig("worker", options, cwd).config.database).toEqual({
        poolSize: 3,
        statementTimeout: 25_000,
    });
});

it("checks worker dependencies without requiring them for a standalone web process", () => {
    const vars = { ...env, REDIS_URL: "", AUTOMATION_GITHUB_APPS_FILE: "/app/apps.json" };
    write("database: {worker: {poolSize: 1}}");
    expect(loadConfig("web", vars, cwd).config.database.poolSize).toBe(20);
    expect(() => loadConfig("worker", vars, cwd)).toThrow("REDIS_URL");
    expect(() => loadConfig("worker", { ...vars, REDIS_URL: env.REDIS_URL }, cwd)).toThrow(
        "database.worker.poolSize",
    );
});

it.each([
    ["worker: {maxAttemps: 1}", "worker.maxAttemps"],
    ["worker: {metricsPort: 65536}", "worker.metricsPort"],
    ["worker: {jobLease: 100ms}", "worker.jobLease"],
    ["worker: {maxAttempts: 2, maxAttempts: 3}", "DUPLICATE_KEY"],
    ["upload: {maxFileSize: 3GBB}", "upload.maxFileSize"],
    ["upload: {maxFileSize: 5}", "upload.maxFileSize"],
    ["upload: {maxFileSize: 999999999TiB}", "upload.maxFileSize"],
    ["upload: {maxConcurrentPerProject: 10}", "upload.maxConcurrentPerProject"],
    ["upload: {maxConcurrentPerPlan: 7}", "upload.maxConcurrentPerPlan"],
    ["upload: {idleTimeout: 4h}", "upload.idleTimeout"],
    ["upload: {maxTemporaryStorage: 1GiB}", "upload.maxFileSize"],
    ["events: {maxConnections: 2}", "events.maxConnectionsPerUser"],
    ["rateLimit: {enabled: 'false'}", "rateLimit.enabled"],
    ["security: {trustedProxies: [localhost]}", "security.trustedProxies.0"],
    ["security: {login: {allowedGitHubIds: [abc]}}", "security.login.allowedGitHubIds.0"],
    ["logging: {level: warn}\n---\nlogging: {level: info}", "MULTIPLE_DOCS"],
    ["logging: [", "Invalid YAML"],
])("rejects invalid policy %s", (input, path) => {
    write(input);
    expect(() => readSettings(undefined, cwd)).toThrow(path);
});

it.each([
    ["APP_ORIGIN", "http://localhost:3000/admin"],
    ["BETTER_AUTH_URL", "invalid"],
    ["DATABASE_URL", "redis://localhost"],
    ["REDIS_URL", "not-a-connection-string"],
    ["S3_ENDPOINT", "s3://bucket"],
    ["APIV3_DISTRIBUTION_SIGNER", "./relative/file"],
])("rejects an invalid %s before attempting to connect", (key, value) => {
    expect(() => loadConfig("web", { ...env, [key]: value }, cwd)).toThrow(key);
});

it("reports the fields that need attention without echoing credential values", () => {
    const secret = "private-example";
    write(`security: {token: ${secret}}`);
    const read = () => readSettings(undefined, cwd);
    expect(read).toThrow("security.token");
    expect(read).not.toThrow(secret);
    write("{}");
    const load = () => loadConfig("web", { ...env, BETTER_AUTH_SECRET: secret }, cwd);
    expect(load).toThrow("BETTER_AUTH_SECRET");
    expect(load).not.toThrow(secret);
});
