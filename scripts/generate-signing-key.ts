import type { ManifestScheme } from "@/infrastructure/signing/manifest";
import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

function arg(name: string): string | undefined {
    const index = process.argv.indexOf(`--${name}`);
    return index >= 0
        ? process.argv[index + 1]
        : undefined;
}

async function main(): Promise<void> {
    const scheme = arg("scheme") as ManifestScheme | undefined;
    const outDir = arg("out-dir") ?? ".";
    if (scheme !== "ml-dsa-87" && scheme !== "rsa-4096") {
        throw new Error(
            "用法: bun run signing-key:generate -- --scheme ml-dsa-87|rsa-4096 --out-dir <dir>");
    }
    const force = process.argv.includes("--force");
    const writeFlag = force
        ? "w"
        : "wx";
    const pair = scheme === "ml-dsa-87"
        ? generateKeyPairSync("ml-dsa-87")
        : generateKeyPairSync("rsa", { modulusLength: 4096 });
    const publicDer = pair.publicKey.export({ type: "spki", format: "der" });
    const keyId = createHash("sha256").update(publicDer).digest("hex");
    await mkdir(outDir, { recursive: true, mode: 0o700 });
    await writeFile(
        join(outDir, `${scheme}.public.pem`),
        pair.publicKey.export({ type: "spki", format: "pem" }),
        { mode: 0o644, flag: writeFlag },
    );
    await writeFile(
        join(outDir, `${scheme}.private.pem`),
        pair.privateKey.export({ type: "pkcs8", format: "pem" }),
        { mode: 0o600, flag: writeFlag },
    );
    await writeFile(join(outDir, `${scheme}.key-id`), `${keyId}\n`, {
        mode: 0o644,
        flag: writeFlag,
    });
    console.log(`scheme: ${scheme}`);
    console.log(`keyId: ${keyId}`);
    console.log(`public: ${join(outDir, `${scheme}.public.pem`)}`);
    console.log(`private: ${join(outDir, `${scheme}.private.pem`)}`);
}

main().catch((error) => {
    console.error(error instanceof Error
        ? error.message
        : error);
    process.exit(1);
});
