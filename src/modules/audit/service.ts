import type { Database } from "@/infrastructure/db";
import { auditLogs } from "@/infrastructure/db/schema";
import { getLogger } from "@/infrastructure/http/logger";

type AuditExecutor = Pick<Database, "insert">;

export type AuditInput = {
    organizationId?: string | null;
    actorUserId?: string | null;
    action: string;
    targetType?: string | null;
    targetId?: string | null;
    metadata?: Record<string, unknown>;
    requestId?: string | null;
};

export async function recordAudit(executor: AuditExecutor, input: AuditInput): Promise<void> {
    await executor.insert(auditLogs).values({
        organizationId: input.organizationId ?? null,
        actorUserId: input.actorUserId ?? null,
        action: input.action,
        targetType: input.targetType ?? null,
        targetId: input.targetId ?? null,
        metadata: input.metadata ?? {},
        requestId: input.requestId ?? null,
    });
}

export async function recordAuditSafe(executor: AuditExecutor, input: AuditInput): Promise<void> {
    try {
        await recordAudit(executor, input);
    } catch (error) {
        getLogger().error({ err: error, action: input.action }, "failed to write audit log");
    }
}
