#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";

const request = JSON.parse(readFileSync(0, "utf8"));
const config = JSON.parse(readFileSync("/etc/apiv3/distribution.json", "utf8"));
const { projectId, channelId, destination } = request;
const policy = config[projectId]?.[channelId]?.[destination];
const bytes = Buffer.from(request.bytes, "base64");
if (
    !policy
    || !bytes.length
    || bytes.length > 2097152
    || createHash("sha256").update(bytes).digest("hex") !== request.sha256
) {
    throw new Error("Invalid signing request");
}

function run(command, args, input) {
    if (typeof command !== "string" || !isAbsolute(command)) {
        throw new Error("Absolute executable path required");
    }
    let result;
    result = spawnSync(command, args, {
        input,
        timeout: 25000,
        maxBuffer: 4194304,
        killSignal: "SIGKILL",
        encoding: "utf8",
    });
    if (result.status !== 0 || !result.stdout) {
        throw new Error("Signing failed");
    }
    return result.stdout;
}

if (destination === "sparkle") {
    if (
        !bytes.toString("utf8").startsWith("<?xml ")
        || !request.required.every(({ keyId }) => policy.keyIds.includes(keyId))
    ) {
        throw new Error("Unexpected Sparkle feed or key");
    }
    process.stdout.write(run(policy.command, [], JSON.stringify(request)));
} else {
    const fingerprint = policy.fingerprint.toUpperCase();
    if (
        !["apt", "rpm"].includes(destination)
        || !isAbsolute(policy.home)
        || !/^[A-F0-9]{40,64}$/.test(fingerprint)
        || !request.fingerprints.some((value) => value.toUpperCase() === fingerprint)
    ) {
        throw new Error("Unapproved OpenPGP key");
    }
    const index = bytes.toString("utf8");
    if (destination === "apt" ? !/^SHA256:$/m.test(index) : !index.includes("<repomd ")) {
        throw new Error("Unexpected repository metadata");
    }
    const sign = (mode) =>
        run(
            policy.gpg ?? "/usr/bin/gpg",
            [
                "--homedir",
                policy.home,
                "--batch",
                "--no-tty",
                "--pinentry-mode",
                "error",
                "--local-user",
                fingerprint,
                "--armor",
                "--digest-algo",
                "SHA512",
                "--output",
                "-",
                mode,
            ],
            bytes,
        );
    const detached = sign("--detach-sign");
    process.stdout.write(
        JSON.stringify(
            destination === "apt"
                ? { inRelease: sign("--clearsign"), releaseGpg: detached }
                : { ascSignature: detached },
        ),
    );
}
