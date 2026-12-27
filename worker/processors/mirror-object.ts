import { syncObjectToMirror } from "@/modules/mirrors/sync";

import { JobError } from "../lib/errors";

export async function processMirrorObject(payload: Record<string, unknown>) {
    const objectKey = String(payload.objectKey ?? "");
    const mirrorId = String(payload.mirrorId ?? "");
    if (!objectKey || !mirrorId) {
        throw new JobError("JOB_PAYLOAD_INVALID", "镜像任务缺少 objectKey 或 mirrorId", false);
    }
    try {
        await syncObjectToMirror({ objectKey, mirrorId });
    } catch (error) {
        const message = error instanceof Error
            ? error.message
            : "MIRROR_SYNC_FAILED";
        if (
            message.startsWith("MIRROR_ENDPOINT_MISSING") ||
            message.startsWith("MIRROR_PROTOCOL_UNSUPPORTED")
        ) {
            throw new JobError(message, message, false);
        }
        throw error;
    }
    return { objectKey, mirrorId };
}
