import { type Database, getDb } from "@/infrastructure/db";
import { auditLogs, user } from "@/infrastructure/db/schema";
import { ApiError } from "@/infrastructure/http/errors";
import { getLogger } from "@/infrastructure/http/logger";
import { decodeCursor, encodeCursor } from "@/lib/cursor";
import { getOrganizationRole } from "@/modules/access/service";
import { and, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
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

const visibleEvents: Record<string, readonly string[]> = {
    "project.created": ["slug", "name"],
    "project.updated": ["slug", "name"],
    "project.channel_created": ["name"],
    "project.channel_updated": ["name"],
    "project.channel_deleted": ["name"],
    "project.target_created": [],
    "project.target_updated": [],
    "project.target_deleted": [],
    "announcement.created": [],
    "announcement.updated": [],
    "announcement.translation_updated": ["locale"],
    "announcement.translation_copied": ["locale"],
    "announcement.translation_deleted": ["locale"],
    "announcement.published": [],
    "announcement.archived": [],
    "announcement.deleted": [],
    "automation.queued": ["channelId", "version", "mode"],
    "automation.cancel": [],
    "automation.pause": [],
    "automation.activate": ["channelId"],
    "distribution.activated": [],
};

function visibleMetadata(action: string, metadata: Record<string, unknown>) {
    return Object.fromEntries(
        Object.entries(metadata).filter(
            ([key, value]) => visibleEvents[action]?.includes(key) && typeof value === "string",
        ),
    );
}

export async function listOrganizationAuditLogs(
    userId: string,
    organizationId: string,
    query: AuditLogQueryInput,
): Promise<AuditLogListDto> {
    const db = getDb();
    const role = await getOrganizationRole(userId, organizationId, db);
    if (!role) {
        throw ApiError.notFound("ORGANIZATION_NOT_FOUND", "组织不存在");
    }
    const owner = role === "owner";

    const conditions = [eq(auditLogs.organizationId, organizationId)];
    if (!owner) {
        conditions.push(inArray(auditLogs.action, Object.keys(visibleEvents)));
    }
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
        conditions.push(
            sql`(${auditLogs.createdAt}, ${auditLogs.id}) < (${decoded.createdAt}::timestamptz, ${decoded.id}::uuid)`,
        );
    }

    const limit = query.limit ?? 50;
    const rows = await db
        .select({
            log: auditLogs,
            cursorTime: sql<string>`to_char(${auditLogs.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
            actorName: user.name,
            actorEmail: owner ? user.email : sql<null>`null`,
        })
        .from(auditLogs)
        .leftJoin(user, eq(auditLogs.actorUserId, user.id))
        .where(and(...conditions))
        .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
        .limit(limit + 1);

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page.at(-1);

    return {
        items: page.map((row) => ({
            id: row.log.id,
            organizationId: row.log.organizationId,
            actorUserId: row.log.actorUserId,
            actorName: row.actorName ?? null,
            actorEmail: row.actorEmail ?? null,
            action: row.log.action,
            targetType: row.log.targetType,
            targetId: row.log.targetId,
            metadata: owner ? row.log.metadata : visibleMetadata(row.log.action, row.log.metadata),
            requestId: owner ? row.log.requestId : null,
            createdAt: row.log.createdAt.toISOString(),
        })),
        nextCursor:
            hasMore && last
                ? encodeCursor({
                      createdAt: last.cursorTime,
                      id: last.log.id,
                  })
                : null,
    };
}
