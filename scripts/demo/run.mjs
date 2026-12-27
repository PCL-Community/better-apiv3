import {spawn, spawnSync} from "node:child_process";
import {createHash, randomBytes} from "node:crypto";
import {once} from "node:events";
import {existsSync, mkdtempSync, readdirSync, readFileSync, rmSync} from "node:fs";
import {createServer, request} from "node:http";
import {join, relative} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import {fileURLToPath} from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const name = "better-apiv3-demo";
const image = `localhost/${name}:local`;
const owner = "io.better-apiv3.demo";
const label = `${owner}=1`;
const port = 3468;
const host = `127.0.0.1:${port}`;
const origin = `http://${host}`;
const containers = [];
const storage = `${name}-postgres`;
const assets = `${name}-assets`;
const password = `${name}-password`;
const mirrorKey = `${name}-mirror`;
const cli = ["--remote=false"];

function podman(args, options = {}) {
    const result = spawnSync("podman", [...cli, ...args], {
        cwd: root,
        encoding: "utf8",
        ...options,
    });
    if (result.error) {
        throw result.error;
    }
    if (result.status !== 0 && !options.allowFailure) {
        throw new Error(result.stderr?.trim() || `Podman failed: ${args[0]}`);
    }
    return result;
}

function ensureStorage(volume) {
    podman(["volume", "create", "--ignore", "--label", label, volume]);
    const [info] = JSON.parse(podman(["volume", "inspect", volume]).stdout);
    if (info.Labels?.[owner] !== "1" || info.Driver !== "local" || Object.keys(info.Options
                                                                               ?? {}).length) {
        throw new Error(`Refusing to use a volume outside this demo: ${volume}`);
    }
}

function ensureSecret(key) {
    podman(["secret", "create", "--ignore", "--label", label, key, "-"], {
        input: randomBytes(32).toString("hex"),
    });
    const [info] = JSON.parse(podman(["secret", "inspect", key]).stdout);
    if (info.Spec.Labels?.[owner] !== "1") {
        throw new Error(`This secret does not belong to the demo: ${key}`);
    }
}

function start(part, args) {
    const id = podman([
        "run",
        "--detach",
        "--rm",
        "--http-proxy=false",
        "--image-volume=ignore",
        "--name",
        `${name}-${part}`,
        "--label",
        label,
        ...args,
    ]).stdout.trim();
    containers.unshift(id);
    return id;
}

function stop(id) {
    const result = podman(["stop", "--ignore", "--time", "5", id], {allowFailure: true});
    if (result.status
        !== 0
        && podman(["container", "exists", id], {allowFailure: true}).status
        !== 1) {
        console.warn(result.stderr.trim());
        process.exitCode = 1;
    }
}

function sourceDigest() {
    const files = ["package.json", "bun.lock", "tsconfig.json", "next.config.ts"];
    for (const dir of ["src", "messages", "drizzle", "worker", "scripts/demo"]) {
        const entries = readdirSync(join(root, dir), {recursive: true, withFileTypes: true});
        for (const entry of entries) {
            const path = join(entry.parentPath, entry.name);
            if (entry.isFile() && !entry.name.startsWith(".env") && path !== import.meta.filename) {
                files.push(relative(root, path));
            }
        }
    }
    const hash = createHash("sha256");
    for (const file of files.sort()) {
        const bytes = readFileSync(join(root, file));
        hash.update(JSON.stringify([file, bytes.length])).update(bytes);
    }
    return hash.digest("hex");
}

async function build(signal, rebuild) {
    const sourceLabel = `${owner}.source`;
    const digest = sourceDigest();
    const cached = podman(["image", "inspect", image], {allowFailure: true});
    if (!rebuild
        && cached.status
        === 0
        && JSON.parse(cached.stdout)[0].Labels?.[sourceLabel]
        === digest) {
        console.log("Using the existing demo image.");
        return;
    }
    console.log("Building the isolated demo image. The first build may take a few minutes…");
    const child = spawn(
        "podman",
        [
            ...cli,
            "build",
            "--quiet",
            rebuild
                ? "--no-cache"
                : "--layers",
            "--network=none",
            "--http-proxy=false",
            "--label",
            `${sourceLabel}=${digest}`,
            "--ignorefile",
            "scripts/demo/ignore",
            "--file",
            "scripts/demo/Containerfile",
            "--tag",
            image,
            ".",
        ],
        {
            cwd: root,
            stdio: "inherit",
            signal,
        },
    );
    const [code] = await once(child, "exit");
    if (code !== 0) {
        throw new Error("Demo image build failed.");
    }
}

function proxy(socketPath) {
    return createServer((req, res) => {
        if (
            req.headers.host !== host ||
            (
                req.headers.origin && req.headers.origin !== origin
            ) ||
            !req.url?.startsWith("/") ||
            req.url.startsWith("//")
        ) {
            res.writeHead(403).end();
            return;
        }
        const headers = {...req.headers};
        for (const key of Object.keys(headers)) {
            if (
                key.startsWith("x-forwarded-") ||
                key === "forwarded" ||
                key === "authorization" ||
                key === "x-local-source"
            ) {
                delete headers[key];
            }
        }
        if (headers.cookie) {
            headers.cookie = headers.cookie
                .split(/;\s*/)
                .filter((cookie) => cookie.startsWith("demo-"))
                .join("; ");
        }
        const upstream = request(
            {socketPath, headers, path: req.url, method: req.method},
            (response) => {
                res.writeHead(response.statusCode, response.headers);
                response.pipe(res);
            },
        );
        res.on("close", () => upstream.destroy());
        upstream.on("error", () => {
            if (!res.headersSent) {
                res.writeHead(
                    503,
                    {"Content-Type": "text/plain; charset=utf-8", "Retry-After": "5"},
                );
            }
            res.end("演示环境正在启动，请稍后刷新。");
        });
        req.pipe(upstream);
    });
}

async function ready(id, check, signal) {
    for (let i = 0; i < 90; i++) {
        signal.throwIfAborted();
        if (await check()) {
            return;
        }
        if (podman(["container", "exists", id], {allowFailure: true}).status !== 0) {
            throw new Error(`Demo container exited during startup: ${id.slice(0, 12)}`);
        }
        await delay(500, undefined, {signal});
    }
    throw new Error("Demo startup timed out.");
}

async function main() {
    const option = process.argv[2];
    if (process.argv.length > 3 || (
        option && option !== "--stop" && option !== "--rebuild"
    )) {
        throw new Error("Usage: bun run demo [--stop | --rebuild]");
    }
    if (option === "--stop") {
        const ids = podman(["ps", "--filter", `label=${label}`, "--format", "{{.Names}} {{.ID}}"])
            .stdout.trim()
            .split("\n");
        const idFor = (part) => ids.find((row) => row.startsWith(`${name}-${part} `))
            ?.split(" ")[1];
        const web = idFor("web");
        const services = [idFor("cache"), idFor("db")].filter(Boolean);
        if (!web && !services.length) {
            console.log(
                "No running demo containers. To cancel an image build, press Ctrl+C in its terminal.",
            );
        }
        if (web) {
            stop(web);
            // The foreground launcher cleans up when its web log stream ends.
            for (let attempt = 0; services.length && attempt < 25; attempt++) {
                if (
                    services.every(
                        (id) => podman(["container", "exists", id], {allowFailure: true}).status
                                === 1,
                    )
                ) {
                    return;
                }
                await delay(200);
            }
        }
        for (const id of services) {
            stop(id);
        }
        return;
    }
    if (!existsSync(join(root, "node_modules/.bin/next"))) {
        throw new Error("Run bun install --frozen-lockfile first.");
    }
    const controller = new AbortController();
    const {signal} = controller;
    for (const event of ["SIGINT", "SIGTERM", "SIGHUP"]) {
        process.on(event, () => controller.abort());
    }
    const bridge = mkdtempSync("/tmp/better-apiv3-demo-");
    const socket = join(bridge, "demo.sock");
    const server = proxy(socket);
    try {
        server.listen(port, "127.0.0.1");
        await once(server, "listening");
        await build(signal, option === "--rebuild");
        signal.throwIfAborted();
        console.log("Starting the local demo…");
        ensureStorage(storage);
        ensureStorage(assets);
        ensureSecret(password);
        ensureSecret(mirrorKey);

        const db = start("db", [
            "--network=none",
            "--volume",
            `${storage}:/var/lib/postgresql:Z`,
            "--env",
            "POSTGRES_USER=demo",
            "--env",
            "POSTGRES_DB=better_apiv3_demo",
            "--secret",
            `${password},type=env,target=POSTGRES_PASSWORD`,
            "docker.io/library/postgres:18-alpine",
            "postgres",
            "-c",
            "listen_addresses=127.0.0.1",
        ]);
        const network = `--network=container:${db}`;
        const cache = start("cache", [
            network,
            "docker.io/library/redis:8-alpine",
            "redis-server",
            "--bind",
            "127.0.0.1",
            "--save",
            "",
            "--appendonly",
            "no",
        ]);
        await ready(
            db,
            () =>
                podman(
                    [
                        "exec",
                        db,
                        "pg_isready",
                        "-h",
                        "127.0.0.1",
                        "-U",
                        "demo",
                        "-d",
                        "better_apiv3_demo",
                    ],
                    {allowFailure: true},
                ).status === 0,
            signal,
        );
        await ready(
            cache,
            () =>
                podman(["exec", cache, "redis-cli", "ping"], {allowFailure: true}).stdout.trim() ===
                "PONG",
            signal,
        );
        const web = start("web", [
            network,
            "--pull=never",
            "--cap-drop=all",
            "--security-opt=no-new-privileges",
            "--volume",
            `${bridge}:/bridge:Z`,
            "--volume",
            `${assets}:/demo:Z`,
            "--secret",
            `${password},type=env,target=DEMO_DB_PASSWORD`,
            "--secret",
            `${mirrorKey},type=env,target=MIRROR_CREDENTIAL_KEY`,
            image,
        ]);
        const logs = spawn("podman", [...cli, "logs", "--follow", web], {stdio: "inherit"});
        const finished = once(logs, "exit");
        try {
            await ready(
                web,
                async () => {
                    if (!existsSync(socket)) {
                        return false;
                    }
                    return fetch(`${origin}/v3/ready`, {
                        redirect: "manual",
                        signal: AbortSignal.timeout(5000),
                    })
                        .then(async (response) => {
                            await response.body?.cancel();
                            return response.ok;
                        })
                        .catch(() => false);
                },
                signal,
            );
            signal.throwIfAborted();
            console.log(
                `
Demo running  ${origin}/preview
Setup guide   ${origin}/preview?guide=1
Mock GitHub   ${origin}/preview?github=1
Linked repo   ${origin}/preview?github=1&linked=1

Ctrl+C stops the demo and keeps your data.
`,
            );
            await Promise.race([finished, once(signal, "abort")]);
        } finally {
            logs.kill();
        }
    } catch (error) {
        if (!signal.aborted) {
            throw error;
        }
    } finally {
        server.close();
        server.closeAllConnections();
        for (const id of containers) {
            stop(id);
        }
        rmSync(bridge, {recursive: true, force: true});
    }
}

main().catch((error) => {
    console.error(
        error.code === "EADDRINUSE"
            ? `The demo port is already in use: ${origin}`
            : error.message,
    );
    process.exitCode = 1;
});
