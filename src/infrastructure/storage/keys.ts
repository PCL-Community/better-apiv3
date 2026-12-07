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
