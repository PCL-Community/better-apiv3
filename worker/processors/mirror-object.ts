import { syncObjectToMirror } from "@/modules/mirrors/sync";

import { JobError } from "../lib/errors";

export async function processMirrorObject(
    payload: Record<string, unknown>,
    lease: { jobId: string; generation: number; signal?: AbortSignal },
) {
    const objectKey = String(payload.objectKey ?? "");
    const mirrorId = String(payload.mirrorId ?? "");
    if (!objectKey || !mirrorId) {
        throw new JobError("JOB_PAYLOAD_INVALID", "镜像任务缺少 objectKey 或 mirrorId", false);
    }
    try {
        await syncObjectToMirror({ objectKey, mirrorId, ...lease });
    } catch (error) {
        const message = error instanceof Error ? error.message : "MIRROR_SYNC_FAILED";
        if (/^MIRROR_[A-Z0-9_]+$/.test(message)) {
            const retryable = ![
                "MIRROR_ENDPOINT_MISSING",
                "MIRROR_PROTOCOL_UNSUPPORTED",
                "MIRROR_STATE_NOT_FOUND",
                "MIRROR_DISABLED",
                "MIRROR_SYNC_SUPERSEDED",
                "MIRROR_URL_NOT_HTTPS",
                "MIRROR_HTTP_STATUS_401",
                "MIRROR_HTTP_STATUS_403",
                "MIRROR_APPROVAL_REVOKED",
            ].includes(message);
            throw new JobError(message, message, retryable);
        }
        throw error;
    }
    return { objectKey, mirrorId };
}
