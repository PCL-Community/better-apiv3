import { createHash } from "node:crypto";

export function createEtag(body: string | Uint8Array): string {
    return `"${createHash("sha256").update(body).digest("base64url")}"`;
}

export function isNotModified(ifNoneMatch: string | null | undefined, etag: string): boolean {
    if (!ifNoneMatch) {
        return false;
    }

    return ifNoneMatch
        .split(",")
        .map((value) => value.trim())
        .some((value) => value === "*" || value === etag);
}
