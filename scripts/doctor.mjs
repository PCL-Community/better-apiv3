#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, readFileSync, statSync } from "node:fs";
import net from "node:net";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Report everything a local stack needs before `bun run dev` can work, so
// failures surface together instead of one at a time. Read-only: it never
// changes files or database state. See docs/quickstart/ for the setup steps.

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const results = [];

function report(level, title, detail, fix) {
    results.push({ level, title, detail, fix });
}

function run(command, args) {
    const result = spawnSync(command, args, { encoding: "utf8" });
    return result.status === 0 ? result.stdout.trim() : null;
}

function loadEnv() {
    const path = join(root, ".env.local");
    if (!existsSync(path)) {
        report(
            "fail",
            ".env.local",
            "file is missing",
            "cp .env.example .env.local  # then edit it (docs/quickstart/03-configure.md)",
        );
        return {};
    }
    const values = {};
    for (const raw of readFileSync(path, "utf8").split(/\r?\n/)) {
        let line = raw.trim();
        if (!line || line.startsWith("#")) {
            continue;
        }
        if (line.startsWith("export ")) {
            line = line.slice("export ".length);
        }
        const split = line.indexOf("=");
        if (split <= 0) {
            continue;
        }
        const key = line.slice(0, split).trim();
        let value = line.slice(split + 1);
        if (
            (value.startsWith('"') && value.endsWith('"'))
            || (value.startsWith("'") && value.endsWith("'"))
        ) {
            value = value.slice(1, -1);
        }
        values[key] = value;
    }
    return values;
}

function checkTools() {
    const bun = run("bun", ["--version"]);
    if (bun) {
        const major = Number(bun.split(".")[0]);
        report(
            major >= 1 ? "ok" : "warn",
            "bun",
            bun,
            major >= 1 ? undefined : "bun 1.5 or later is expected",
        );
    } else {
        report("fail", "bun", "not found", "install Bun 1.5 from https://bun.com");
    }

    const node = Number(process.versions.node.split(".")[0]);
    report(
        node >= 26 ? "ok" : "warn",
        "node",
        process.versions.node,
        node >= 26 ? undefined : "the console build expects Node.js 26 or later",
    );

    const cargo = run("cargo", ["--version"]);
    report(
        cargo ? "ok" : "fail",
        "cargo",
        cargo ?? "not found",
        cargo ? undefined : "install a stable Rust toolchain with the 2024 edition",
    );
    const rustc = run("rustc", ["--version"]);
    if (!rustc) {
        report("fail", "rustc", "not found", "install a stable Rust toolchain");
    }

    const openssl = run("openssl", ["version"]);
    if (openssl) {
        const version = openssl.match(/OpenSSL\s+(\d+)\.(\d+)/);
        const recent =
            version
            && (Number(version[1]) > 3 || (Number(version[1]) === 3 && Number(version[2]) >= 5));
        report(
            recent ? "ok" : "warn",
            "openssl",
            openssl,
            recent ? undefined : "signing and ML-DSA need OpenSSL 3.5 or later",
        );
    } else {
        report("warn", "openssl", "CLI not found", "needed to generate the 32-byte keys");
    }

    const engine = run("docker", ["--version"])
        ? `docker ${run("docker", ["--version"])}`
        : run("podman", ["--version"])
          ? `podman ${run("podman", ["--version"])}`
          : null;
    report(
        engine ? "ok" : "fail",
        "container engine",
        engine ?? "neither docker nor podman found",
        engine ? undefined : "install Docker with Compose v2, or Podman with podman-compose",
    );
}

function parseYaml(text) {
    const config = { console: null };
    let inConsole = false;
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.replace(/\s+$/, "");
        if (!line.trim() || line.trim().startsWith("#")) {
            continue;
        }
        const top = line.match(/^([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/);
        if (top) {
            inConsole = false;
            const [, key, value] = top;
            if (key === "console" && value === "") {
                inConsole = true;
                config.console = {};
            } else if (value !== "") {
                config[key] = value.replace(/^["']|["']$/g, "");
            }
            continue;
        }
        if (inConsole && config.console) {
            const sub = line.match(/^\s+([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/);
            if (sub) {
                config.console[sub[1]] = sub[2].trim().replace(/^["']|["']$/g, "");
            }
        }
    }
    return config;
}

function checkConfig(env) {
    const configured = env.APIV3_CONFIG ?? "backend/apiv3.yaml";
    const yamlPath = resolve(root, configured);
    if (!existsSync(yamlPath)) {
        report(
            "fail",
            "APIV3_CONFIG",
            `${configured} does not exist`,
            "cp backend/apiv3.example.yaml backend/apiv3.yaml",
        );
        return {};
    }
    const config = parseYaml(readFileSync(yamlPath, "utf8"));
    report("ok", "APIV3_CONFIG", configured);

    if (config.object_root) {
        if (!isAbsolute(config.object_root)) {
            report(
                "fail",
                "object_root",
                `${config.object_root} is not absolute`,
                "use an absolute path outside the checkout (docs/quickstart/03-configure.md)",
            );
        } else if (!existsSync(config.object_root)) {
            report(
                "warn",
                "object_root",
                `${config.object_root} does not exist yet`,
                `mkdir -p '${config.object_root}'  # then: bun run ctl storage-init`,
            );
        } else {
            try {
                accessSync(config.object_root, constants.W_OK);
                if (!statSync(config.object_root).isDirectory()) {
                    report("fail", "object_root", `${config.object_root} is not a directory`);
                } else {
                    report("ok", "object_root", config.object_root);
                }
            } catch {
                report(
                    "fail",
                    "object_root",
                    `${config.object_root} is not writable`,
                    "make the directory writable by this user",
                );
            }
        }
    } else if (!config.s3) {
        report(
            "fail",
            "object store",
            "neither object_root nor s3 is configured",
            "set an absolute object_root in backend/apiv3.yaml (docs/quickstart/03-configure.md)",
        );
    } else {
        report("ok", "s3", "configured");
    }

    if (!config.console) {
        report(
            "warn",
            "console",
            "disabled: /admin and / return 404",
            "enable the console block in backend/apiv3.yaml (docs/quickstart/03-configure.md)",
        );
        return config;
    }

    const ids = config.console.allowed_github_ids ?? "";
    if (!/\d/.test(ids)) {
        report(
            "fail",
            "console.allowed_github_ids",
            "no numeric GitHub ID",
            "list your numeric ID, e.g. allowed_github_ids: [123456]",
        );
    } else if (ids.includes("123456")) {
        report(
            "warn",
            "console.allowed_github_ids",
            "still contains the example ID",
            "replace 123456 with your own numeric GitHub ID",
        );
    } else {
        report("ok", "console.allowed_github_ids", ids);
    }

    const assets = config.console.assets ?? "console/dist";
    if (existsSync(resolve(root, assets))) {
        report("ok", "console.assets", assets);
    } else {
        report("fail", "console.assets", `${assets} does not exist`, "bun run console:build");
    }

    for (const name of ["APIV3_GITHUB_ID", "APIV3_GITHUB_SECRET"]) {
        report(
            env[name] ? "ok" : "fail",
            name,
            env[name] ? "set" : "missing from .env.local",
            env[name]
                ? undefined
                : "set the OAuth App credentials (docs/quickstart/05-sign-in-and-bootstrap.md)",
        );
    }

    const session = env.APIV3_SESSION_KEY ?? "";
    if (!session) {
        report("fail", "APIV3_SESSION_KEY", "missing from .env.local", "openssl rand -hex 32");
    } else if (!/^[0-9a-fA-F]{64}$/.test(session)) {
        report(
            "fail",
            "APIV3_SESSION_KEY",
            "not 64 hex digits",
            "generate it with: openssl rand -hex 32",
        );
    } else {
        report("ok", "APIV3_SESSION_KEY", "64 hex digits");
    }

    const mirror = env.APIV3_MIRROR_KEY ?? "";
    if (mirror && session && mirror.toLowerCase() === session.toLowerCase()) {
        report(
            "fail",
            "APIV3_MIRROR_KEY",
            "equals APIV3_SESSION_KEY",
            "generate a second, different key: openssl rand -hex 32",
        );
    } else if (mirror && !/^[0-9a-fA-F]{64}$/.test(mirror)) {
        report("fail", "APIV3_MIRROR_KEY", "not 64 hex digits", "openssl rand -hex 32");
    }
    return config;
}

function tcp(host, port, timeout = 1500) {
    return new Promise((done) => {
        const socket = net.createConnection({ host, port });
        const finish = (value) => {
            socket.destroy();
            done(value);
        };
        socket.setTimeout(timeout, () => finish(false));
        socket.once("connect", () => finish(true));
        socket.once("error", () => finish(false));
    });
}

function redisPing(host, port) {
    return new Promise((done) => {
        const socket = net.createConnection({ host, port });
        let buffer = "";
        const finish = (value) => {
            socket.destroy();
            done(value);
        };
        socket.setTimeout(1500, () => finish(false));
        socket.once("error", () => finish(false));
        socket.once("connect", () => socket.write("PING\r\n"));
        socket.on("data", (chunk) => {
            buffer += chunk.toString("utf8");
            if (buffer.includes("+PONG")) {
                finish(true);
            }
        });
    });
}

function url(value) {
    try {
        return new URL(value);
    } catch {
        return null;
    }
}

async function checkServices(env, config) {
    const database = url(env.APIV3_DATABASE_URL ?? "");
    if (!env.APIV3_DATABASE_URL) {
        report(
            "fail",
            "APIV3_DATABASE_URL",
            "missing from .env.local",
            "copy the line from .env.example",
        );
    } else if (!database) {
        report(
            "fail",
            "APIV3_DATABASE_URL",
            "not a valid URL",
            "postgres://app:PASSWORD@127.0.0.1:55432/apiv3_dev",
        );
    } else if (await tcp(database.hostname, Number(database.port || 5432))) {
        let schema = null;
        try {
            const { default: pg } = await import("pg");
            const client = new pg.Client({ connectionString: env.APIV3_DATABASE_URL });
            await client.connect();
            const result = await client.query("SELECT to_regclass('public.organizations') AS t");
            schema = result.rows?.[0]?.t ?? null;
            await client.end();
        } catch {
            schema = undefined;
        }
        if (schema === null) {
            report(
                "warn",
                "PostgreSQL",
                "reachable but the schema is not migrated",
                "bun run ctl migrate",
            );
        } else if (schema) {
            report(
                "ok",
                "PostgreSQL",
                `${database.hostname}:${database.port || 5432} (schema present)`,
            );
        } else {
            report("ok", "PostgreSQL", `${database.hostname}:${database.port || 5432}`);
        }
    } else {
        report(
            "fail",
            "PostgreSQL",
            `cannot reach ${database.hostname}:${database.port || 5432}`,
            "docker compose up -d postgres redis   # docs/quickstart/02-services.md",
        );
    }

    const redis = url(env.APIV3_REDIS_URL ?? "");
    if (!env.APIV3_REDIS_URL) {
        report("warn", "APIV3_REDIS_URL", "unset: readiness and shared request budgets degrade");
    } else if (!redis) {
        report("fail", "APIV3_REDIS_URL", "not a valid URL", "redis://127.0.0.1:56379");
    } else if (await redisPing(redis.hostname, Number(redis.port || 6379))) {
        report("ok", "Redis", `${redis.hostname}:${redis.port || 6379}`);
    } else {
        report(
            "fail",
            "Redis",
            `cannot reach ${redis.hostname}:${redis.port || 6379}`,
            "docker compose up -d postgres redis   # docs/quickstart/02-services.md",
        );
    }

    const listen = (config.listen ?? "127.0.0.1:3400").split(":");
    const host = listen[0] || "127.0.0.1";
    const port = Number(listen[1] ?? 3400);
    if (await tcp(host, port, 500)) {
        report(
            "warn",
            "listen address",
            `${host}:${port} is already in use`,
            "stop the other process; Web cannot bind this port",
        );
    } else {
        report("ok", "listen address", `${host}:${port} is free`);
    }
}

const env = { ...loadEnv() };
for (const key of Object.keys(env)) {
    if (process.env[key] !== undefined) {
        env[key] = process.env[key];
    }
}

checkTools();
const config = checkConfig(env);
await checkServices(env, config);

const order = { fail: 0, warn: 1, ok: 2 };
results.sort((a, b) => order[a.level] - order[b.level]);

for (const result of results) {
    const mark = result.level === "ok" ? "ok  " : result.level === "warn" ? "warn" : "FAIL";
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
    process.exit(1);
}
console.log(`All checks passed${warnings ? ` with ${warnings} warning(s)` : ""}`);
