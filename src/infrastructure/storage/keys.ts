import { getEnv } from "@/infrastructure/env";

export function safeFileName(fileName: string): string {
    const base = fileName.split(/[\\/]/).pop() ?? "artifact";
    const sanitized = base.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "");
    return sanitized.slice(0, 128) || "artifact";
}

export function stagingKey(input: {
    organizationId: string;
    projectId: string;
    sessionId: string;
}): string {
    return `_staging/${input.organizationId}/${input.projectId}/${input.sessionId}/source`;
}

export function publishedArtifactKey(input: {
    projectId: string;
    sha256: string;
    fileName: string;
}): string {
    return `published/${input.projectId}/${input.sha256}/${safeFileName(input.fileName)}`;
}

export function patchObjectKey(input: {
    projectId: string;
    baseSha256: string;
    targetSha256: string;
    patchSha256: string;
}): string {
    return `patches/${input.projectId}/bsdiff/BSDIFF40/${input.baseSha256}_${input.targetSha256}_${input.patchSha256}.patch`;
}

export function sparklePublicationKey(input: {
    projectId: string;
    sha256: string;
}): string {
    return `sparkle/${input.projectId}/publications/${input.sha256}.xml`;
}

export function sparkleSignatureKey(input: {
    projectId: string;
    sha256: string;
    suffix: "mldsa" | "rsa";
}): string {
    return `sparkle/${input.projectId}/signatures/${input.sha256}.xml.${input.suffix}`;
}

export function repoPackageKey(input: {
    projectId: string;
    format: "apt" | "rpm";
    sha256: string;
    fileName: string;
}): string {
    return `repos/${input.projectId}/packages/${input.format}/${input.sha256}/${safeFileName(input.fileName)}`;
}

export function repoSnapshotFileKey(input: {
    projectId: string;
    publicationId: string;
    logicalPath: string;
}): string {
    const cleanPath = input.logicalPath.replace(/^\/+/, "");
    return `repos/${input.projectId}/snapshots/${input.publicationId}/${cleanPath}`;
}

export function publicObjectUrl(objectKey: string): string | null {
    const base = getEnv().S3_PUBLIC_BASE_URL?.replace(/\/+$/, "");
    return base
        ? `${base}/${objectKey}`
        : null;
}

export function isSafeObjectKey(value: string): boolean {
    return (
        value.length > 0 &&
        value.length <= 1024 &&
        !value.startsWith("/") &&
        !value.includes("..") &&
        !value.includes("\\")
    );
}
