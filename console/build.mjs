import { spawnSync } from "node:child_process";
import { copyFile, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
process.chdir(import.meta.dirname);

const demo = process.argv[2] === "--demo";
const out = demo ? "dist-demo" : "dist";

const build = spawnSync(process.execPath, [require.resolve("next/dist/bin/next"), "build"], {
    stdio: "inherit",
    env: {
        ...process.env,
        NEXT_TELEMETRY_DISABLED: "1",
        NEXT_PUBLIC_APIV3_DEMO: demo ? "1" : "0",
    },
});

if (build.error) {
    throw build.error;
}
if (build.status !== 0) {
    process.exit(build.status ?? 1);
}

await mkdir(join(out, "_next/static"), { recursive: true });
await copyFile("src/views/icon.svg", join(out, "icon.svg"));
await copyFile(
    join(dirname(require.resolve("@scalar/api-reference")), "browser/standalone.js"),
    join(out, "_next/static/scalar.js"),
);
