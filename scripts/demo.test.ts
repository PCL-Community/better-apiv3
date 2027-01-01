import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function stopDemo(engine: string, executable: string, script: string) {
    const directory = mkdtempSync(join(tmpdir(), "apiv3-demo-cli-"));

    try {
        writeFileSync(
            join(directory, executable),
            `#!/bin/sh
${script}`,
            { mode: 0o700 },
        );
        return spawnSync(
            process.execPath,
            ["--no-env-file", join(import.meta.dir, "demo.ts"), "--stop"],
            {
                env: { PATH: directory, CONTAINER_ENGINE: engine, APIV3_DEMO_INSTANCE: "cli-test" },
                encoding: "utf8",
                timeout: 10000,
            },
        );
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
}

test("a Docker setting for integration tests does not prevent stopping a local Podman demo", () => {
    const result = stopDemo(
        "docker",
        "podman",
        [
            'if [ "$1" = "--version" ]; then echo "podman version 6.0"; exit 0; fi',
            '[ "$1" = "--remote=false" ] && [ "$2" = ps ]',
        ].join("\n"),
    );

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("No running demo containers");
});

test("a failing custom Podman command reports the underlying local error", () => {
    const result = stopDemo(
        "custom-podman",
        "custom-podman",
        'echo "Storage is unavailable" >&2\nexit 125',
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Storage is unavailable");
});
