import { join } from "node:path";
import type { Subprocess } from "bun";
import { localEnvironment, root } from "./env.ts";

const children = new Set<Subprocess>();
const exit = Promise.withResolvers<number>();

for (const [signal, status] of [
    ["SIGINT", 130],
    ["SIGTERM", 143],
    ["SIGHUP", 129],
] as const) {
    process.once(signal, () => exit.resolve(status));
}

function track<T extends Subprocess>(child: T): T {
    children.add(child);
    void child.exited.then(() => children.delete(child));
    return child;
}

async function compile() {
    const build = track(
        Bun.spawn(
            [
                "cargo",
                "build",
                "--locked",
                "--bin",
                "apiv3-web",
                "--message-format=json-render-diagnostics",
            ],
            { cwd: root, stdout: "pipe", stderr: "inherit" },
        ),
    );
    const [status, output] = await Promise.all([build.exited, new Response(build.stdout).text()]);
    if (status !== 0) {
        throw new Error("Rust Web build failed");
    }

    for (const line of output.trim().split("\n")) {
        const artifact = JSON.parse(line);
        if (
            artifact.reason === "compiler-artifact"
            && artifact.target.name === "apiv3-web"
            && artifact.executable
        ) {
            return artifact.executable as string;
        }
    }
    throw new Error("Cargo did not report an apiv3-web executable");
}

function serveConsole() {
    const env: Record<string, string> = {};
    for (const name of [
        "HOME",
        "PATH",
        "USERPROFILE",
        "SystemRoot",
        "TEMP",
        "TMP",
        "TMPDIR",
        "LANG",
        "TERM",
        "COLORTERM",
        "NO_COLOR",
        "FORCE_COLOR",
    ]) {
        const value = process.env[name];
        if (value !== undefined) {
            env[name] = value;
        }
    }

    return track(
        Bun.spawn([process.execPath, "--no-env-file", "--bun", "node_modules/vite/bin/vite.js"], {
            cwd: join(root, "console"),
            env,
            stdout: "inherit",
            stderr: "inherit",
        }),
    );
}

async function run() {
    if (Bun.argv.length === 3 && Bun.argv[2] === "--console") {
        return Promise.race([serveConsole().exited, exit.promise]);
    }
    if (Bun.argv.length !== 2) {
        throw new Error("Usage: bun run dev or bun run dev:console");
    }

    const result = await Promise.race([compile(), exit.promise]);
    if (typeof result === "number") {
        return result;
    }
    const api = track(
        Bun.spawn([result, "--dev-api"], {
            cwd: root,
            env: localEnvironment(),
            stdout: "inherit",
            stderr: "inherit",
        }),
    );
    const consoleServer = serveConsole();
    return Promise.race([api.exited, consoleServer.exited, exit.promise]);
}

try {
    process.exitCode = await run();
} catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
} finally {
    const shutdown = [...children].map(async (child) => {
        child.kill("SIGTERM");
        const force = setTimeout(() => child.kill("SIGKILL"), 3000);
        await child.exited;
        clearTimeout(force);
    });
    await Promise.all(shutdown);
}
