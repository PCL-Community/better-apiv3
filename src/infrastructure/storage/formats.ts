import type { ArtifactFormat } from "@/infrastructure/db/schema/enums";

const singleFileExtensions = new Set([
    ".exe",
    ".msi",
    ".appimage",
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
            return "zip_single_file";
        }
    }
    if (head.length >= 2 && head[0] === 0x1f && head[1] === 0x8b) {
        return "tar_gz";
    }

    const lower = fileName.toLowerCase();
    if (lower.endsWith(".zip")) {
        return "zip_single_file";
    }
    if (lower.endsWith(".tar.gz") || lower.endsWith(".tgz")) {
        return "tar_gz";
    }
    const extension = lower.slice(lower.lastIndexOf("."));
    if (singleFileExtensions.has(extension)) {
        return "single_file";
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
    if (packageFormat === "appimage" && format !== "single_file") {
        return "AppImage 目标必须是 single_file";
    }
    if (packageFormat === "macos-app" && format === "single_file") {
        return "macOS 应用必须是 zip_single_file 或 tar_gz";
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
