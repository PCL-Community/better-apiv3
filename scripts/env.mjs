#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Run a command with the repository's .env.local exported into its environment.
// The Rust binaries read the process environment; `bun run` does not load
// .env.local for package scripts, so scripts that start a binary go through
// here. Variables already present in the environment win over the file, as
// with Bun, and a missing file is ignored (CI has no .env.local).

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const envFile = join(root, ".env.local");

function parse(source) {
    const values = {};
    for (const raw of source.split(/\r?\n/)) {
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

const env = { ...process.env };
if (existsSync(envFile)) {
    for (const [key, value] of Object.entries(parse(readFileSync(envFile, "utf8")))) {
        if (env[key] === undefined) {
            env[key] = value;
        }
    }
}

const [command, ...args] = process.argv.slice(2);
if (!command) {
    console.error("Usage: node scripts/env.mjs COMMAND [ARGS...]");
    process.exit(2);
}

const result = spawnSync(command, args, {
    cwd: root,
    env,
    stdio: "inherit",
});

if (result.error) {
    console.error(result.error.message);
    process.exit(1);
}

process.exit(result.status ?? 1);
