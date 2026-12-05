import { ApiClientError } from "@/lib/api";

export const KNOWN_API_ERROR_CODES = [
    "UNAUTHENTICATED",
    "FORBIDDEN",
    "NOT_FOUND",
    "RATE_LIMITED",
    "ROW_VERSION_CONFLICT",
    "RELEASE_EXISTS",
    "RELEASE_NOT_FOUND",
    "RELEASE_NOT_EDITABLE",
    "PROJECT_EXISTS",
    "CHANNEL_EXISTS",
    "TARGET_EXISTS",
    "MIRROR_EXISTS",
    "VALIDATION_ERROR",
    "REQUEST_FAILED",
] as const;

export type KnownApiErrorCode = (typeof KNOWN_API_ERROR_CODES)[number];

const KNOWN_API_ERROR_CODE_SET = new Set<string>(KNOWN_API_ERROR_CODES);

function isKnownApiErrorCode(code: string): code is KnownApiErrorCode {
    return KNOWN_API_ERROR_CODE_SET.has(code);
}

export function localizeApiError(
    error: unknown,
    tApiErrors: (key: KnownApiErrorCode) => string,
    fallback: string,
): string {
    if (error instanceof ApiClientError) {
        if (isKnownApiErrorCode(error.code)) {
            return tApiErrors(error.code);
        }
        return error.message || fallback;
    }
    if (error instanceof Error) {
        return error.message || fallback;
    }
    return fallback;
}
