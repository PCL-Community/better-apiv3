import { RedisClient, YAML } from "bun";
import { spawnSync } from "node:child_process";
import { accessSync, constants, readdirSync, readFileSync, statSync } from "node:fs";
import { createServer, isIP } from "node:net";
import { isAbsolute, join, resolve } from "node:path";
import pg from "pg";
import { localEnvironment, root } from "./env.ts";

const order = { fail: 0, warn: 1, ok: 2 };
type Level = keyof typeof order;
type Finding = { level: Level; title: string; detail: string; fix?: string };
const results: Finding[] = [];

function report(level: Level, title: string, detail: string, fix?: string) {
    results.push({ level, title, detail, fix });
}

function version(command: string, args = ["--version"]) {
    const result = spawnSync(command, args, {
        encoding: "utf8",
        timeout: 5000,
        stdio: ["ignore", "pipe", "ignore"],
    });
    return result.status === 0 ? result.stdout.trim().split("\n")[0] : undefined;
}

function checkTools(env: NodeJS.ProcessEnv) {
    const bun = Bun.semver.satisfies(Bun.version, ">=1.5.0");
    report(bun ? "ok" : "fail", "Bun", Bun.version, "Install Bun 1.5 or later.");

    for (const tool of ["cargo", "rustc"]) {
        const value = version(tool);
        report(value ? "ok" : "fail", tool, value ?? "not found", "Install stable Rust.");
    }

    const node = version("node");
    const major = Number(node?.match(/^v(\d+)/)?.[1]);
    report(
        major >= 26 ? "ok" : "warn",
        "Node.js",
        node ?? "not found",
        "Use Node.js 26 for integration, browser and capacity tests. Vite runs on Bun.",
    );

    const openssl = version("openssl", ["version"]);
    const release = openssl?.match(/^OpenSSL\s+(\d+)\.(\d+)/);
    const recent = release && (+release[1] > 3 || (+release[1] === 3 && +release[2] >= 5));
    report(
        recent ? "ok" : "warn",
        "OpenSSL",
        openssl ?? "CLI not found",
        "Install OpenSSL 3.5 or later with ML-DSA support and the development headers.",
    );

    const engine = env.CONTAINER_ENGINE
        ? version(env.CONTAINER_ENGINE)
        : (version("podman") ?? version("docker"));
    report(
        engine ? "ok" : "warn",
        "Container engine",
        engine ?? "not found",
        "Use Podman or Docker for local services. The demo requires Podman.",
    );
}

function mapping(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === "object" && !Array.isArray(value);
}

function readConfig(path: string | undefined): Record<string, unknown> | undefined {
    if (path === undefined) {
        report(
            "warn",
            "APIV3_CONFIG",
            "unset, using the built-in API-only defaults",
            "Set APIV3_CONFIG=backend/apiv3.yaml to enable your local settings.",
        );
        return {};
    }

    try {
        const config = YAML.parse(readFileSync(resolve(root, path), "utf8"));
        if (mapping(config)) {
            report("ok", "APIV3_CONFIG", path);
            return config;
        }
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            report(
                "fail",
                "APIV3_CONFIG",
                "file not found",
                "Copy backend/apiv3.example.yaml to the configured path.",
            );
            return;
        }
    }

    report(
        "fail",
        "APIV3_CONFIG",
        "cannot read a YAML mapping",
        "Run bun run ctl check for details.",
    );
}

function requireSetting(env: NodeJS.ProcessEnv, name: string, hint: string) {
    const present = !!env[name]?.trim();
    report(present ? "ok" : "fail", name, present ? "set" : "missing", hint);
}

function checkStorage(config: Record<string, unknown>, env: NodeJS.ProcessEnv) {
    const path = config.object_root;

    if (config.s3 != null && path != null) {
        report(
            "fail",
            "Storage",
            "both object_root and s3 are set",
            "Configure exactly one object store.",
        );
    } else if (mapping(config.s3)) {
        for (const key of ["APIV3_S3_ACCESS_KEY_ID", "APIV3_S3_SECRET_ACCESS_KEY"]) {
            requireSetting(env, key, "Set the S3 credentials before initializing the bucket.");
        }
    } else if (typeof path !== "string" || !isAbsolute(path)) {
        report(
            "fail",
            "Storage",
            "missing or invalid object_root",
            "Set an absolute object_root or configure s3 in the selected YAML file.",
        );
    } else {
        try {
            if (!statSync(path).isDirectory()) {
                report("fail", "object_root", "not a directory", "Choose a writable directory.");
                return;
            }
            accessSync(path, constants.W_OK | constants.X_OK);
            report("ok", "object_root", path);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") {
                report(
                    "warn",
                    "object_root",
                    "not initialized yet",
                    "Run bun run ctl storage-init.",
                );
            } else {
                report("fail", "object_root", "not writable", "Check the directory permissions.");
            }
        }
    }
}

function checkAssets(assets: unknown) {
    if (typeof assets !== "string" || !assets) {
        report("fail", "console.assets", "missing", "Set console.assets to console/dist.");
        return;
    }

    const directory = resolve(root, assets);
    for (const file of ["index.html", "pages.json"]) {
        const path = join(directory, file);

        try {
            const info = statSync(path);
            if (!info.isFile() || !info.size) {
                report("fail", "console.assets", `invalid ${file}`, "Run bun run console:build.");
                return;
            }
            accessSync(path, constants.R_OK);
        } catch (error) {
            if (
                (error as NodeJS.ErrnoException).code === "ENOENT"
                && directory === join(root, "console/dist")
            ) {
                report(
                    "warn",
                    "console.assets",
                    `missing ${file}`,
                    "Vite development can start without a bundle. Run bun run console:build for static Web.",
                );
            } else {
                report(
                    "fail",
                    "console.assets",
                    `cannot read ${file}`,
                    "Check the asset directory and its permissions.",
                );
            }
            return;
        }
    }

    report("ok", "console.assets", assets);
}

function checkConsole(options: unknown, env: NodeJS.ProcessEnv) {
    if (!mapping(options)) {
        report(
            options == null ? "warn" : "fail",
            "Console",
            options == null ? "disabled, /admin is unavailable" : "invalid configuration",
            "Configure the console section as described in docs/quickstart/03-configure.md.",
        );
        return;
    }

    const ids = options.allowed_github_ids;
    const idHint = "Set console.allowed_github_ids to a list of numeric GitHub user IDs.";
    if (ids === undefined || (Array.isArray(ids) && !ids.length)) {
        report("warn", "console.allowed_github_ids", "no initial sign-in ID", idHint);
    } else if (!Array.isArray(ids) || ids.some((id) => !Number.isSafeInteger(id) || id < 1)) {
        report("fail", "console.allowed_github_ids", "invalid ID list", idHint);
    } else if (ids.includes(123456)) {
        report(
            "warn",
            "console.allowed_github_ids",
            "contains the example ID",
            "Replace 123456 with your own ID.",
        );
    } else {
        report("ok", "console.allowed_github_ids", "configured");
    }

    const origin = typeof options.origin === "string" ? URL.parse(options.origin) : null;
    if (
        !origin
        || origin.username
        || origin.password
        || origin.search
        || origin.hash
        || origin.pathname !== "/"
        || isIP(origin.hostname.replace(/^\[|]$/g, ""))
        || !(
            origin.protocol === "https:"
            || (origin.protocol === "http:" && origin.hostname === "localhost")
        )
    ) {
        report(
            "fail",
            "console.origin",
            "invalid browser origin",
            "Use http://localhost:3400 locally or HTTPS with a domain.",
        );
    }

    const timeout = options.sudo_timeout_minutes;
    if (
        timeout !== undefined
        && (typeof timeout !== "number"
            || !Number.isInteger(timeout)
            || timeout < 1
            || timeout > 720)
    ) {
        report(
            "fail",
            "console.sudo_timeout_minutes",
            "invalid duration",
            "Choose an integer from 1 to 720 or omit the setting to use 15 minutes.",
        );
    }

    checkAssets(options.assets);

    for (const key of ["APIV3_GITHUB_ID", "APIV3_GITHUB_SECRET"]) {
        requireSetting(
            env,
            key,
            "Set the GitHub OAuth App credentials in docs/quickstart/03-configure.md.",
        );
    }

    const session = env.APIV3_SESSION_KEY;
    const mirror = env.APIV3_MIRROR_KEY;
    for (const key of ["APIV3_SESSION_KEY", "APIV3_MIRROR_KEY"]) {
        const value = env[key];
        if (key === "APIV3_MIRROR_KEY" && value === undefined) {
            report(
                "warn",
                key,
                "mirror credentials disabled",
                "Generate a separate key for mirrors.",
            );
        } else if (!value || !/^[a-f0-9]{64}$/i.test(value)) {
            report(
                "fail",
                key,
                "expected 64 hex digits",
                "Generate a fresh key with openssl rand -hex 32.",
            );
        } else if (key === "APIV3_MIRROR_KEY" && mirror?.toLowerCase() === session?.toLowerCase()) {
            report("fail", key, "matches APIV3_SESSION_KEY", "Use a separate key for mirrors.");
        } else {
            report("ok", key, "64 hex digits");
        }
    }
}

function endpoint(value: string | undefined, protocols: string[]) {
    const url = value ? URL.parse(value) : null;
    if (url?.hostname && protocols.includes(url.protocol) && url.port !== "0") {
        return url;
    }
}

async function checkDatabase(connectionString: string | undefined) {
    const url = endpoint(connectionString, ["postgres:", "postgresql:"]);
    if (!url) {
        report(
            "fail",
            "APIV3_DATABASE_URL",
            "missing or invalid PostgreSQL URL",
            "Check the URL in .env.example.",
        );
        return;
    }

    const address = url.host;
    let client: pg.Client | undefined;
    try {
        client = new pg.Client({
            connectionString,
            connectionTimeoutMillis: 2500,
            query_timeout: 2500,
        });
        await client.connect();
        const {
            rows: [state],
        } = await client.query<{ migrated: boolean; restoring: boolean }>(
            "SELECT to_regclass('public.apiv3_schema') IS NOT NULL AS migrated, to_regnamespace('apiv3_recovery') IS NOT NULL AS restoring",
        );

        if (state.restoring) {
            report(
                "fail",
                "PostgreSQL",
                "unfinished restore",
                "Complete the restore before running migrations.",
            );
            return;
        }

        const expected = readdirSync(join(root, "backend/sql")).filter((file) =>
            /^\d+_.+\.sql$/.test(file),
        ).length;
        let count = 0;
        if (state.migrated) {
            const { rows } = await client.query<{ count: number }>(
                "SELECT count(*)::int AS count FROM public.apiv3_schema",
            );
            count = rows[0].count;
        }
        if (count < expected) {
            report(
                "warn",
                "PostgreSQL",
                "connected, migrations pending",
                "Run bun run ctl migrate.",
            );
        } else if (count > expected) {
            report(
                "fail",
                "PostgreSQL",
                "schema newer than this checkout",
                "Check APIV3_DATABASE_URL and the checkout revision.",
            );
        } else {
            report("ok", "PostgreSQL", `${address} (schema present)`);
        }
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "28P01" || code === "28000") {
            report(
                "fail",
                "PostgreSQL",
                "authentication failed",
                "Check the credentials in APIV3_DATABASE_URL.",
            );
        } else {
            report(
                "fail",
                "PostgreSQL",
                `cannot connect or read the schema at ${address}`,
                "Check the service, database name and permissions.",
            );
        }
    } finally {
        await client?.end().catch(() => {});
    }
}

async function checkRedis(connectionString: string | undefined) {
    if (connectionString === undefined) {
        report(
            "warn",
            "APIV3_REDIS_URL",
            "shared request budgets unavailable",
            "Set the Redis URL for deployment readiness.",
        );
        return;
    }

    const url = endpoint(connectionString, ["redis:", "rediss:"]);
    if (!url) {
        report(
            "fail",
            "APIV3_REDIS_URL",
            "invalid Redis URL",
            "Use redis://127.0.0.1:56379 for local Compose.",
        );
        return;
    }

    let client: RedisClient | undefined;
    try {
        client = new RedisClient(connectionString, {
            connectionTimeout: 2500,
            idleTimeout: 2500,
            autoReconnect: false,
        });
        await client.connect();
        await client.ping();
        report("ok", "Redis", url.host);
    } catch {
        report(
            "fail",
            "Redis",
            `cannot ping ${url.host}`,
            "Check the Redis service and APIV3_REDIS_URL.",
        );
    } finally {
        client?.close();
    }
}

async function checkListen(value: unknown = "127.0.0.1:3400", title = "listen") {
    const match = typeof value === "string" && /^(\[[^\]]+]|[^:]+):(\d+)$/.exec(value);
    const host = match && match[1].replace(/^\[|]$/g, "");
    if (!match || !host || !isIP(host) || Number(match[2]) > 65535) {
        report(
            "fail",
            title,
            "invalid socket address",
            'Set listen to an address such as "127.0.0.1:3400".',
        );
        return;
    }

    await new Promise<void>((done) => {
        const server = createServer();
        server.once("error", (error: NodeJS.ErrnoException) => {
            if (error.code === "EADDRINUSE") {
                report(
                    "warn",
                    title,
                    `${match[0]} is in use`,
                    title === "listen"
                        ? "Stop Web or Vite before restarting."
                        : "Stop the running development API before restarting.",
                );
            } else {
                report(
                    "fail",
                    title,
                    `cannot bind ${match[0]}`,
                    "Check the configured network address.",
                );
            }
            done();
        });
        server.listen({ host, port: Number(match[2]), exclusive: true }, () => {
            server.close(() => done());
            report("ok", title, `${match[0]} is available`);
        });
    });
}

async function main() {
    const env = localEnvironment();
    checkTools(env);
    const config = readConfig(env.APIV3_CONFIG);

    if (config) {
        checkStorage(config, env);
        checkConsole(config.console, env);
        await checkListen(config.listen);
        if (config.listen !== "127.0.0.1:3401") {
            await checkListen("127.0.0.1:3401", "Development API");
        }
    }
    await checkDatabase(env.APIV3_DATABASE_URL);
    await checkRedis(env.APIV3_REDIS_URL);

    results.sort((a, b) => order[a.level] - order[b.level]);
    for (const result of results) {
        const mark = result.level === "fail" ? "FAIL" : result.level.padEnd(4);
        console.log(`${mark}  ${result.title}: ${result.detail}`);
        if (result.fix && result.level !== "ok") {
            console.log(`      fix: ${result.fix}`);
        }
    }

    const failures = results.filter((result) => result.level === "fail").length;
    const warnings = results.filter((result) => result.level === "warn").length;
    console.log("");
    if (failures) {
        console.error(`${failures} check(s) failed, ${warnings} warning(s)`);
        process.exitCode = 1;
    } else {
        console.log(`All checks passed${warnings ? ` with ${warnings} warning(s)` : ""}`);
    }
}

await main();
