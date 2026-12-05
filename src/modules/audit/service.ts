import { type Database, getDb } from "@/infrastructure/db";
import { auditLogs, user } from "@/infrastructure/db/schema";
import { ApiError } from "@/infrastructure/http/errors";
import { getLogger } from "@/infrastructure/http/logger";
import { decodeCursor, encodeCursor } from "@/lib/cursor";
import { requireOrganizationRole } from "@/modules/access/service";
import { and, desc, eq, gte, lt, lte, or } from "drizzle-orm";
import { z } from "zod";

import type { AuditLogListDto, AuditLogQueryInput } from "./schemas";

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

const auditCursorSchema = z.object({
    createdAt: z.iso.datetime(),
    id: z.uuid(),
});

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

export async function listOrganizationAuditLogs(
    userId: string,
    organizationId: string,
    query: AuditLogQueryInput,
): Promise<AuditLogListDto> {
    const db = getDb();
    await requireOrganizationRole(userId, organizationId, "viewer", db);

    const conditions = [eq(auditLogs.organizationId, organizationId)];
    if (query.action) {
        conditions.push(eq(auditLogs.action, query.action));
    }
    if (query.targetType) {
        conditions.push(eq(auditLogs.targetType, query.targetType));
    }
    if (query.actorUserId) {
        conditions.push(eq(auditLogs.actorUserId, query.actorUserId));
    }
    if (query.from) {
        conditions.push(gte(auditLogs.createdAt, new Date(query.from)));
    }
    if (query.to) {
        conditions.push(lte(auditLogs.createdAt, new Date(query.to)));
    }
    if (query.cursor) {
        const decoded = decodeCursor(query.cursor, auditCursorSchema);
        if (!decoded) {
            throw ApiError.badRequest("INVALID_CURSOR", "游标无效");
        }
        const cursorDate = new Date(decoded.createdAt);
        conditions.push(
            or(
                lt(auditLogs.createdAt, cursorDate),
                and(eq(auditLogs.createdAt, cursorDate), lt(auditLogs.id, decoded.id)),
            )!,
        );
    }

    const limit = query.limit ?? 50;
    const rows = await db
        .select({
            log: auditLogs,
            actorName: user.name,
            actorEmail: user.email,
        })
        .from(auditLogs)
        .leftJoin(user, eq(auditLogs.actorUserId, user.id))
        .where(and(...conditions))
        .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
        .limit(limit + 1);

    const hasMore = rows.length > limit;
    const page = hasMore
        ? rows.slice(0, limit)
        : rows;
    const last = page.at(-1);

    return {
        items: page.map((row) => (
            {
                id: row.log.id,
                organizationId: row.log.organizationId,
                actorUserId: row.log.actorUserId,
                actorName: row.actorName ?? null,
                actorEmail: row.actorEmail ?? null,
                action: row.log.action,
                targetType: row.log.targetType,
                targetId: row.log.targetId,
                metadata: row.log.metadata,
                requestId: row.log.requestId,
                createdAt: row.log.createdAt.toISOString(),
            }
        )),
        nextCursor:
            hasMore && last
                ? encodeCursor({
                    createdAt: last.log.createdAt.toISOString(),
                    id: last.log.id,
                })
                : null,
    };
}
