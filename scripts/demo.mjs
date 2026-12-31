import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import {
    copyFileSync,
    cpSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { rootCertificates } from "node:tls";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const instance = process.env.APIV3_DEMO_INSTANCE ?? "local";

if (!/^[a-z0-9-]{1,24}$/.test(instance)) {
    throw new Error("Invalid demo instance name");
}

const name = `better-apiv3-preview-${instance}`;
const image = `localhost/${name}:local`;
const owner = "io.better-apiv3.demo";
const label = `${owner}=${instance}`;
const port = 3468;
const host = `127.0.0.1:${port}`;
const origin = `http://${host}`;
const caBundle = `${rootCertificates.join("\n")}\n`;

const containers = [];

// The demo relies on Podman features: secrets, image volumes and --remote=false.
const engine = process.env.CONTAINER_ENGINE ?? "podman";

function available(command) {
    const result = spawnSync(command, ["--version"], { encoding: "utf8" });
    return !result.error && result.status === 0;
}

if (!available(engine)) {
    throw new Error(
        `${engine} was not found on PATH. The demo requires Podman; to use Docker instead, start the manual stack described in docs/quickstart/00-index.md.`,
    );
}

if (engine !== "podman") {
    throw new Error(
        `The demo uses Podman-specific features and cannot run on ${engine}. Install Podman, or start the manual stack described in docs/quickstart/00-index.md.`,
    );
}

function digest(files, seed = "") {
    const hash = createHash("sha256").update(seed);

    for (const file of files.sort()) {
        const bytes = readFileSync(join(root, file));
        hash.update(JSON.stringify([file, bytes.length])).update(bytes);
    }

    return hash.digest("hex");
}

const schema = digest(
    readdirSync(join(root, "backend/sql"))
        .filter((name) => name.endsWith(".sql"))
        .map((name) => `backend/sql/${name}`),
);

const storage = `${name}-postgres-${schema.slice(0, 12)}`;
const bridge = `${name}-socket-${randomBytes(5).toString("hex")}`;
const password = `${name}-password`;
const mirrorKey = `${name}-mirror`;
const cli = ["--remote=false"];

function podman(args, options = {}) {
    const result = spawnSync(engine, [...cli, ...args], {
        cwd: root,
        encoding: "utf8",
        ...options,
    });

    if (result.error) {
        throw result.error;
    }

    if (result.status !== 0 && !options.allowFailure) {
        throw new Error(result.stderr?.trim() || `${engine} failed: ${args[0]}`);
    }

    return result;
}

function ensureStorage(volume) {
    podman(["volume", "create", "--ignore", "--label", label, volume]);
    const [info] = JSON.parse(podman(["volume", "inspect", volume]).stdout);

    if (
        info.Labels?.[owner] !== instance
        || info.Driver !== "local"
        || Object.keys(info.Options ?? {}).length
    ) {
        throw new Error(`Refusing to use a volume outside this demo: ${volume}`);
    }
}

function ensureSecret(key) {
    podman(["secret", "create", "--ignore", "--label", label, key, "-"], {
        input: randomBytes(32).toString("hex"),
    });
    const [info] = JSON.parse(podman(["secret", "inspect", key]).stdout);

    if (info.Spec.Labels?.[owner] !== instance) {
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
    const result = podman(["stop", "--ignore", "--time", "5", id], { allowFailure: true });

    if (
        result.status !== 0
        && podman(["container", "exists", id], { allowFailure: true }).status !== 1
    ) {
        console.warn(result.stderr.trim());
        process.exitCode = 1;
    }
}

async function removeBridge() {
    // Podman can return from stop before the last container releases its socket volume.
    for (let attempt = 0; ; attempt++) {
        const result = podman(["volume", "rm", bridge], { allowFailure: true });

        if (result.status === 0) {
            return;
        }

        if (attempt === 20) {
            console.warn(result.stderr.trim());
            process.exitCode = 1;
            return;
        }

        await delay(250);
    }
}

function sourceDigest() {
    const files = [
        "package.json",
        "bun.lock",
        "console/package.json",
        "console/next.config.ts",
        "console/tsconfig.json",
        "scripts/demo.mjs",
        "console/build.mjs",
        "backend/Cargo.toml",
        "Cargo.toml",
        "Cargo.lock",
        "backend/openapi.json",
    ];

    for (const dir of ["console/src", "console/messages", "backend/src", "backend/sql"]) {
        const entries = readdirSync(join(root, dir), { recursive: true, withFileTypes: true });

        for (const entry of entries) {
            const path = join(entry.parentPath, entry.name);

            if (entry.isFile() && !entry.name.startsWith(".env") && path !== import.meta.filename) {
                files.push(relative(root, path));
            }
        }
    }

    return digest(files, caBundle);
}

async function run(command, args, signal) {
    signal.throwIfAborted();
    const child = spawn(command, args, { cwd: root, stdio: "inherit", signal });
    const [code] = await once(child, "exit");
    if (code !== 0) {
        throw new Error(`${command} failed`);
    }
}

function packageBinary(context, binary) {
    const linked = spawnSync("ldd", [binary], { encoding: "utf8" });

    if (linked.status !== 0 || linked.stdout.includes("not found")) {
        throw new Error("Cannot resolve local shared libraries for the demo.");
    }

    copyFileSync(binary, join(context, "apiv3-demo"));

    for (const line of linked.stdout.split("\n")) {
        const library = line.trim().match(/^(?:\S+\s+=>\s+)?(\/\S+)\s+\(0x/)?.[1];
        if (!library) {
            continue;
        }

        const file = join(context, library);
        mkdirSync(dirname(file), { recursive: true });
        copyFileSync(library, file);
    }
}

async function build(signal, rebuild) {
    const sourceLabel = `${owner}.source`;
    const hash = sourceDigest();
    const cached = podman(["image", "inspect", image], { allowFailure: true });

    if (
        !rebuild
        && cached.status === 0
        && JSON.parse(cached.stdout)[0].Labels?.[sourceLabel] === hash
    ) {
        console.log("Using the existing demo image.");
        return;
    }

    await run(process.execPath, ["console/build.mjs", "--demo"], signal);
    await run("cargo", ["build", "--locked", "--bin", "apiv3-demo", "--features", "demo"], signal);

    const context = mkdtempSync("/tmp/better-apiv3-build-");

    try {
        const target = process.env.CARGO_TARGET_DIR ?? join(root, "target");
        const filesystem = join(context, "files");

        mkdirSync(filesystem);
        packageBinary(filesystem, join(target, "debug/apiv3-demo"));

        const certificates = join(filesystem, "etc/ssl/certs/ca-certificates.crt");
        mkdirSync(dirname(certificates), { recursive: true });
        writeFileSync(certificates, caBundle);

        cpSync(join(root, "console/dist-demo"), join(filesystem, "console"), { recursive: true });
        mkdirSync(join(filesystem, "tmp"), { mode: 0o1777 });

        writeFileSync(
            join(context, "Containerfile"),
            'FROM scratch\nCOPY files /\nENTRYPOINT ["/apiv3-demo"]\n',
        );

        await run(
            engine,
            [
                ...cli,
                "build",
                "--network=none",
                "--http-proxy=false",
                "--pull=never",
                "--quiet",
                "--label",
                label,
                "--label",
                `${sourceLabel}=${hash}`,
                "--tag",
                image,
                context,
            ],
            signal,
        );
    } finally {
        rmSync(context, { recursive: true, force: true });
    }
}

async function ready(id, check, signal) {
    for (let i = 0; i < 90; i++) {
        signal.throwIfAborted();

        if (await check()) {
            return;
        }

        if (podman(["container", "exists", id], { allowFailure: true }).status !== 0) {
            throw new Error(`Demo container exited during startup: ${id.slice(0, 12)}`);
        }

        await delay(500, undefined, { signal });
    }

    throw new Error("Demo startup timed out.");
}

async function main() {
    const option = process.argv[2];

    if (process.argv.length > 3 || (option && option !== "--stop" && option !== "--rebuild")) {
        throw new Error("Usage: bun run demo [--stop | --rebuild]");
    }

    if (option === "--stop") {
        const ids = podman(["ps", "--filter", `label=${label}`, "--format", "{{.Names}} {{.ID}}"])
            .stdout.trim()
            .split("\n");

        const idFor = (part) =>
            ids.find((row) => row.startsWith(`${name}-${part} `))?.split(" ")[1];

        const gateway = idFor("gateway");
        if (gateway) {
            stop(gateway);
        }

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
                        (id) =>
                            podman(["container", "exists", id], { allowFailure: true }).status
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

    if (!["", "console"].some((dir) => existsSync(join(root, dir, "node_modules/.bin/next")))) {
        throw new Error("Run bun install --frozen-lockfile first.");
    }

    const controller = new AbortController();
    const { signal } = controller;

    for (const event of ["SIGINT", "SIGTERM", "SIGHUP"]) {
        process.on(event, () => controller.abort());
    }

    if (podman(["container", "exists", `${name}-web`], { allowFailure: true }).status === 0) {
        console.log(`Demo running  ${origin}/preview\nRun bun run demo --stop before rebuilding.`);
        return;
    }

    let shared = false;

    try {
        await build(signal, option === "--rebuild");
        signal.throwIfAborted();

        console.log("Starting the local demo…");
        ensureStorage(storage);
        ensureStorage(bridge);
        shared = true;
        ensureSecret(password);
        ensureSecret(mirrorKey);

        const db = start("db", [
            "--network=none",
            "--volume",
            `${storage}:/var/lib/postgresql:Z`,
            "--env",
            "POSTGRES_USER=demo",
            "--env",
            "POSTGRES_DB=better_demo",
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
                        "better_demo",
                    ],
                    { allowFailure: true },
                ).status === 0,
            signal,
        );

        await ready(
            cache,
            () =>
                podman(["exec", cache, "redis-cli", "ping"], { allowFailure: true }).stdout.trim()
                === "PONG",
            signal,
        );

        const web = start("web", [
            network,
            "--pull=never",
            "--cap-drop=all",
            "--security-opt=no-new-privileges",
            "--volume",
            `${bridge}:/bridge:z`,
            "--secret",
            `${password},type=env,target=DEMO_DATABASE_PASSWORD`,
            "--secret",
            `${mirrorKey},type=env,target=APIV3_MIRROR_KEY`,
            image,
            "console",
        ]);

        const logs = spawn(engine, [...cli, "logs", "--follow", web], { stdio: "inherit" });
        const finished = once(logs, "exit");

        try {
            const gateway = start("gateway", [
                "--pull=never",
                "--cap-drop=all",
                "--security-opt=no-new-privileges",
                "--publish",
                `${host}:3400`,
                "--volume",
                `${bridge}:/bridge:ro,z`,
                image,
                "gateway",
            ]);

            await ready(
                web,
                async () => {
                    if (
                        podman(["container", "exists", gateway], { allowFailure: true }).status
                        !== 0
                    ) {
                        return false;
                    }

                    return fetch(`${origin}/preview`, {
                        redirect: "manual",
                        signal: AbortSignal.timeout(5000),
                    })
                        .then(async (response) => {
                            await response.body?.cancel();

                            return response.status === 303;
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
        } catch (error) {
            await Promise.race([finished, delay(750)]);
            throw error;
        } finally {
            logs.kill();
        }
    } catch (error) {
        if (!signal.aborted) {
            throw error;
        }
    } finally {
        for (const id of containers) {
            stop(id);
        }

        if (shared) {
            await removeBridge();
        }
    }
}

main().catch((error) => {
    console.error(
        error.code === "EADDRINUSE" ? `The demo port is already in use: ${origin}` : error.message,
    );
    process.exitCode = 1;
});
