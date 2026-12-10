import type { ArtifactFormat } from "@/infrastructure/db/schema/enums";

const singleFileExtensions = new Set([
    ".exe",
    ".msi",
    ".dmg",
    ".pkg",
    ".bin",
    ".run",
    ".tar",
]);

export function detectArtifactFormat(
    fileName: string,
    head: Uint8Array,
): ArtifactFormat | null {
    if (head.length >= 4) {
        const isZip =
            head[0] === 0x50 &&
            head[1] === 0x4b &&
            (
                (
                    head[2] === 0x03 && head[3] === 0x04
                ) ||
                (
                    head[2] === 0x05 && head[3] === 0x06
                ) ||
                (
                    head[2] === 0x07 && head[3] === 0x08
                )
            );
        if (isZip) {
            return "zip";
        }
    }
    if (head.length >= 2 && head[0] === 0x1f && head[1] === 0x8b) {
        return "tar_gz";
    }

    const lower = fileName.toLowerCase();
    // Do not fall back to archive formats by extension alone when magic bytes failed.
    if (lower.endsWith(".zip") || lower.endsWith(".tar.gz") || lower.endsWith(".tgz")) {
        return null;
    }
    const extension = lower.slice(lower.lastIndexOf("."));
    if (singleFileExtensions.has(extension)) {
        return "single_file";
    }
    return null;
}

export function hasDebMagic(head: Uint8Array): boolean {
    // Debian .deb files are Unix `ar` archives starting with "!<arch>\n" (8 bytes).
    return (
        head.length >= 8 &&
        head[0] === 0x21 &&
        head[1] === 0x3c &&
        head[2] === 0x61 &&
        head[3] === 0x72 &&
        head[4] === 0x63 &&
        head[5] === 0x68 &&
        head[6] === 0x3e &&
        head[7] === 0x0a
    );
}

export function hasRpmMagic(head: Uint8Array): boolean {
    // RPM lead starts with 0xed 0xab 0xee 0xdb.
    return (
        head.length >= 4 &&
        head[0] === 0xed &&
        head[1] === 0xab &&
        head[2] === 0xee &&
        head[3] === 0xdb
    );
}

export function detectRepoPackageFormat(
    fileName: string,
    head: Uint8Array,
): "apt" | "rpm" | null {
    const lower = fileName.toLowerCase();
    if (hasDebMagic(head) && lower.endsWith(".deb")) {
        return "apt";
    }
    if (hasRpmMagic(head) && lower.endsWith(".rpm")) {
        return "rpm";
    }
    return null;
}

export function isDirectPackageFormat(packageFormat: string): boolean {
    return packageFormat !== "deb" && packageFormat !== "rpm";
}

export function validateArtifactFormat(
    packageFormat: string,
    format: ArtifactFormat,
): string | null {
    if (!isDirectPackageFormat(packageFormat)) {
        return "deb/rpm 目标属于包仓库，不接受自更新产物";
    }
    if (packageFormat === "tar-gz" && format !== "tar_gz") {
        return "tar-gz 目标必须是 tar_gz";
    }
    if (packageFormat === "macos-app" && format === "single_file") {
        return "macOS 应用必须是 zip 或 tar_gz";
    }
    if (packageFormat === "portable" && format === "tar_gz") {
        return "portable 目标不支持 tar_gz";
    }
    return null;
}

export function hasBsdiffMagic(head: Uint8Array): boolean {
    return (
        head.length >= 8 &&
        head[0] === 0x42 &&
        head[1] === 0x53 &&
        head[2] === 0x44 &&
        head[3] === 0x49 &&
        head[4] === 0x46 &&
        head[5] === 0x46 &&
        head[6] === 0x34 &&
        head[7] === 0x30
    );
}

function readBsdiffOfft(buf: Uint8Array, offset: number): number | null {
    // BSDIFF40 uses 64-bit little-endian sign-magnitude integers (offtin).
    let y = BigInt(buf[offset + 7]! & 0x7f);
    for (let i = 6; i >= 0; i -= 1) {
        y = (
                y << 8n
            ) | BigInt(buf[offset + i]!);
    }
    if ((
            buf[offset + 7]! & 0x80
        ) !== 0) {
        y = -y;
    }
    if (y < 0n || y > BigInt(Number.MAX_SAFE_INTEGER)) {
        return null;
    }
    return Number(y);
}

export type BsdiffHeader = {
    ctrlLen: number;
    diffLen: number;
    newSize: number;
};

export function parseBsdiffHeader(head: Uint8Array): BsdiffHeader | null {
    if (head.length < 32 || !hasBsdiffMagic(head)) {
        return null;
    }
    const ctrlLen = readBsdiffOfft(head, 8);
    const diffLen = readBsdiffOfft(head, 16);
    const newSize = readBsdiffOfft(head, 24);
    if (ctrlLen === null || diffLen === null || newSize === null) {
        return null;
    }
    return { ctrlLen, diffLen, newSize };
}
