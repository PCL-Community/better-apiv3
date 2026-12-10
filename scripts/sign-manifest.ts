import {
    type ManifestScheme,
    type SignatureDomain,
    signManifest,
} from "@/infrastructure/signing/manifest";
import { createPrivateKey } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

function arg(name: string): string | undefined {
    const index = process.argv.indexOf(`--${name}`);
    return index >= 0
        ? process.argv[index + 1]
        : undefined;
}

async function main(): Promise<void> {
    const manifestPath = arg("manifest");
    const scheme = arg("scheme") as ManifestScheme | undefined;
    const keyPath = arg("key");
    const outPath = arg("out");
    const domain = (
        arg("domain") ?? "manifest"
    ) as SignatureDomain;
    if (!manifestPath || !scheme || !keyPath || !outPath) {
        throw new Error(
            "用法: bun run sign:manifest -- --manifest <file> --scheme ml-dsa-87|rsa-4096 --key <private.pem> --out <signature> [--domain manifest|sparkle]",
        );
    }
    if (scheme !== "ml-dsa-87" && scheme !== "rsa-4096") {
        throw new Error("scheme 必须是 ml-dsa-87 或 rsa-4096");
    }
    if (domain !== "manifest" && domain !== "sparkle") {
        throw new Error("domain 必须是 manifest 或 sparkle");
    }
    const bytes = await readFile(manifestPath);
    const privateKey = createPrivateKey(await readFile(keyPath));
    const signature = signManifest({ bytes, scheme, privateKey, domain });
    await writeFile(outPath, signature);
    console.log(`${scheme} (${domain}) signature: ${outPath} (${signature.length} bytes)`);
}

main().catch((error) => {
    console.error(error instanceof Error
        ? error.message
        : error);
    process.exit(1);
});
