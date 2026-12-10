import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

function arg(name: string): string | undefined {
    const index = process.argv.indexOf(`--${name}`);
    return index >= 0
        ? process.argv[index + 1]
        : undefined;
}

async function hasBinary(bin: string): Promise<boolean> {
    try {
        await execFileAsync("which", [bin]);
        return true;
    } catch {
        return false;
    }
}

async function main(): Promise<void> {
    const format = arg("format");
    const inputPath = arg("in");
    const keyRef = arg("key");
    const outDir = arg("out-dir") ?? ".";
    const preferredTool = arg("tool");

    if ((
            format !== "apt" && format !== "rpm"
        ) || !inputPath || !keyRef) {
        throw new Error(
            "用法: bun run sign:repo -- --format apt|rpm --in <Release|repomd.xml> --key <fingerprint-or-keyfile> [--out-dir <dir>] [--tool sq|gpg]",
        );
    }

    await mkdir(outDir, { recursive: true });

    const useSq =
        preferredTool === "sq" ||
        (
            preferredTool !== "gpg" && (
                              await hasBinary("sq")
                          )
        );

    if (useSq) {
        const keyFlag = keyRef.includes("/") || keyRef.endsWith(".pgp") || keyRef.endsWith(".asc")
            ? ["--signer-file", keyRef]
            : ["--signer", keyRef];

        if (format === "apt") {
            const inReleasePath = join(outDir, "InRelease");
            const releaseGpgPath = join(outDir, "Release.gpg");
            await execFileAsync("sq", [
                "sign",
                ...keyFlag,
                "--cleartext",
                "--output",
                inReleasePath,
                inputPath,
            ]);
            await execFileAsync("sq", [
                "sign",
                ...keyFlag,
                "--signature-file",
                releaseGpgPath,
                inputPath,
            ]);
            console.log(`Generated APT signatures with sq: ${inReleasePath}, ${releaseGpgPath}`);
        } else {
            const ascPath = join(outDir, "repomd.xml.asc");
            await execFileAsync("sq", [
                "sign",
                ...keyFlag,
                "--signature-file",
                ascPath,
                inputPath,
            ]);
            console.log(`Generated RPM signature with sq: ${ascPath}`);
        }
        return;
    }

    // Fallback to gpg (strict SHA-512)
    if (format === "apt") {
        const inReleasePath = join(outDir, "InRelease");
        const releaseGpgPath = join(outDir, "Release.gpg");
        await execFileAsync("gpg", [
            "--batch",
            "--yes",
            "--digest-algo",
            "SHA512",
            "--local-user",
            keyRef,
            "--clearsign",
            "--output",
            inReleasePath,
            inputPath,
        ]);
        await execFileAsync("gpg", [
            "--batch",
            "--yes",
            "--digest-algo",
            "SHA512",
            "--local-user",
            keyRef,
            "--armor",
            "--detach-sign",
            "--output",
            releaseGpgPath,
            inputPath,
        ]);
        console.log(`Generated APT signatures with gpg: ${inReleasePath}, ${releaseGpgPath}`);
    } else {
        const ascPath = join(outDir, "repomd.xml.asc");
        await execFileAsync("gpg", [
            "--batch",
            "--yes",
            "--digest-algo",
            "SHA512",
            "--local-user",
            keyRef,
            "--armor",
            "--detach-sign",
            "--output",
            ascPath,
            inputPath,
        ]);
        console.log(`Generated RPM signature with gpg: ${ascPath}`);
    }
}

main().catch((error) => {
    console.error(error instanceof Error
        ? error.message
        : error);
    process.exit(1);
});
