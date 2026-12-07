import { type ChildProcess, spawn } from "node:child_process";

const children: ChildProcess[] = [];
const exited = new Set<ChildProcess>();
let stopping = false;

function signalChildGroup(child: ChildProcess, signal: NodeJS.Signals): void {
    if (!child.pid) {
        return;
    }
    try {
        process.kill(-child.pid, signal);
    } catch {
        try {
            child.kill(signal);
        } catch {
            // process already exited
        }
    }
}

function start(command: string, args: string[]): ChildProcess {
    const child = spawn(command, args, {
        env: process.env,
        stdio: "inherit",
        detached: true,
    });
    children.push(child);
    child.on("exit", (code) => {
        exited.add(child);
        if (!stopping && code !== 0) {
            void shutdown(code ?? 1);
        } else if (stopping && exited.size >= children.length) {
            process.exit(code ?? 0);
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
        if (!exited.has(child)) {
            signalChildGroup(child, "SIGTERM");
        }
    }
    if (exited.size >= children.length) {
        process.exit(code);
    }
    setTimeout(() => {
        for (const child of children) {
            if (!exited.has(child)) {
                signalChildGroup(child, "SIGKILL");
            }
        }
        process.exit(code);
    }, 5_000).unref();
}

process.on("SIGINT", () => void shutdown(0));
process.on("SIGTERM", () => void shutdown(0));

start("bunx", ["tsx", "worker/main.ts"]);
start("bunx", ["next", "dev", "-p", "3100"]);
