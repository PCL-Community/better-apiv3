import { cleanupExpiredSessions } from "@/modules/uploads/service";

export async function processCleanupUploadSessions(): Promise<Record<string, unknown>> {
    const cleaned = await cleanupExpiredSessions();
    return { cleaned };
}
