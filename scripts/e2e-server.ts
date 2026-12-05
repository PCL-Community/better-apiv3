import { type ChildProcess, spawn } from "node:child_process";

const children: ChildProcess[] = [];
let stopping = false;

function start(command: string, args: string[]): ChildProcess {
    const child = spawn(command, args, {
        env: process.env,
        stdio: "inherit",
    });
    children.push(child);
    child.on("exit", (code) => {
        if (!stopping && code !== 0) {
            void shutdown(code ?? 1);
        }
    });
    return child;
}

async function shutdown(code = 0): Promise<void> {
    if (stopping) {
        return;
    }
    stopping = true;
    for (const child of children) {
        child.kill("SIGTERM");
    }
    setTimeout(() => {
        for (const child of children) {
            if (!child.killed) {
                child.kill("SIGKILL");
            }
        }
        process.exit(code);
    }, 5_000).unref();
}

process.on("SIGINT", () => void shutdown(0));
process.on("SIGTERM", () => void shutdown(0));

start("bunx", ["tsx", "worker/main.ts"]);
start("bunx", ["next", "dev", "-p", "3100"]);
