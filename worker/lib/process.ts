import { spawn } from "node:child_process";

export async function runProcess(input: {
    command: string;
    args: string[];
    cwd: string;
    timeoutMs: number;
    maxOutputBytes?: number;
}): Promise<void> {
    await new Promise<void>((resolve, reject) => {
        const child = spawn(input.command, input.args, {
            cwd: input.cwd,
            shell: false,
            env: {
                ...process.env,
                HOME: input.cwd,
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
        const timer = setTimeout(() => {
            if (!settled) {
                settled = true;
                child.kill("SIGKILL");
                reject(new Error(`PROCESS_TIMEOUT: ${output.slice(-1000)}`));
            }
        }, input.timeoutMs);
        child.on("error", (error) => {
            if (!settled) {
                settled = true;
                clearTimeout(timer);
                reject(error);
            }
        });
        child.on("exit", (code, signal) => {
            if (settled) {
                return;
            }
            settled = true;
            clearTimeout(timer);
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
