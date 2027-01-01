import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";

export const root = join(import.meta.dir, "..");

export function localEnvironment(directory = root, inherited: NodeJS.ProcessEnv = process.env) {
    let file: NodeJS.ProcessEnv = {};

    try {
        file = parseEnv(readFileSync(join(directory, ".env.local"), "utf8"));
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
            throw new Error("Cannot read .env.local. Check its permissions and format.");
        }
    }

    return { ...file, ...inherited };
}

async function run(args: string[]) {
    if (!args.length) {
        console.error("Usage: bun --no-env-file scripts/env.ts COMMAND [ARGS...]");
        return 2;
    }

    const child = Bun.spawn(args, {
        cwd: root,
        env: localEnvironment(),
        stdio: ["inherit", "inherit", "inherit"],
    });

    process.once("SIGINT", () => child.kill("SIGINT"));
    process.once("SIGTERM", () => child.kill("SIGTERM"));
    return child.exited;
}

if (import.meta.main) {
    try {
        process.exitCode = await run(process.argv.slice(2));
    } catch (error) {
        console.error(error instanceof Error ? error.message : "Failed to launch the command.");
        process.exitCode = 1;
    }
}
