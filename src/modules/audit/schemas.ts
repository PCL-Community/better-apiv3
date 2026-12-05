import { z } from "@hono/zod-openapi";

export const AuditOrgParamsSchema = z.object({
    orgId: z.uuid(),
});

export const AuditLogQuerySchema = z.object({
    action: z.string().trim().min(1).max(128).optional(),
    targetType: z.string().trim().min(1).max(64).optional(),
    actorUserId: z.string().trim().min(1).max(128).optional(),
    from: z.iso.datetime().optional(),
    to: z.iso.datetime().optional(),
    cursor: z.string().trim().min(1).max(512).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const AuditLogItemSchema = z
    .object({
        id: z.uuid(),
        organizationId: z.uuid().nullable(),
        actorUserId: z.string().nullable(),
        actorName: z.string().nullable(),
        actorEmail: z.string().nullable(),
        action: z.string(),
        targetType: z.string().nullable(),
        targetId: z.string().nullable(),
        metadata: z.record(z.string(), z.unknown()),
        requestId: z.string().nullable(),
        createdAt: z.iso.datetime(),
    })
    .openapi("AuditLogItem");

export const AuditLogListSchema = z
    .object({
        items: z.array(AuditLogItemSchema),
        nextCursor: z.string().nullable(),
    })
    .openapi("AuditLogList");

export type AuditLogItemDto = z.infer<typeof AuditLogItemSchema>;
export type AuditLogListDto = z.infer<typeof AuditLogListSchema>;
export type AuditLogQueryInput = z.infer<typeof AuditLogQuerySchema>;
