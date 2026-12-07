import { spawn } from "node:child_process";

export async function runProcess(input: {
    command: string;
    args: string[];
    cwd: string;
    timeoutMs: number;
    maxOutputBytes?: number;
    signal?: AbortSignal;
}): Promise<void> {
    if (input.signal?.aborted) {
        throw new Error("PROCESS_ABORTED");
    }
    await new Promise<void>((resolve, reject) => {
        const child = spawn(input.command, input.args, {
            cwd: input.cwd,
            shell: false,
            env: {
                NODE_ENV: process.env.NODE_ENV ?? "production",
                PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
                HOME: input.cwd,
                TMPDIR: input.cwd,
                LANG: "C.UTF-8",
            },
            stdio: "pipe",
        });
        let output = "";
        let settled = false;
        const maxOutput = input.maxOutputBytes ?? 64 * 1024;
        const append = (chunk: Buffer) => {
            if (output.length < maxOutput) {
                output += chunk.toString("utf8").slice(0, maxOutput - output.length);
            }
        };
        child.stdout?.on("data", append);
        child.stderr?.on("data", append);

        const cleanup = () => {
            clearTimeout(timer);
            input.signal?.removeEventListener("abort", onAbort);
        };

        const onAbort = () => {
            if (!settled) {
                settled = true;
                cleanup();
                child.kill("SIGKILL");
                reject(new Error("PROCESS_ABORTED"));
            }
        };
        input.signal?.addEventListener("abort", onAbort, { once: true });

        const timer = setTimeout(() => {
            if (!settled) {
                settled = true;
                cleanup();
                child.kill("SIGKILL");
                reject(new Error(`PROCESS_TIMEOUT: ${output.slice(-1000)}`));
            }
        }, input.timeoutMs);
        child.on("error", (error) => {
            if (!settled) {
                settled = true;
                cleanup();
                reject(error);
            }
        });
        child.on("close", (code, signal) => {
            if (settled) {
                return;
            }
            settled = true;
            cleanup();
            if (code === 0) {
                resolve();
                return;
            }
            reject(
                new Error(
                    `PROCESS_FAILED code=${code ?? "null"} signal=${signal
                                                                    ?? "null"}: ${output.slice(-2000)}`,
                ),
            );
        });
    });
}
