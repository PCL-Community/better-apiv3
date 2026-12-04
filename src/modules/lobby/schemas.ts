import { z } from "@hono/zod-openapi";

const slugSchema = z
    .string()
    .trim()
    .min(1)
    .max(63)
    .regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/, "必须是小写字母、数字或连字符");

export const HeartbeatStatusSchema = z
    .enum(["operational", "degraded", "unavailable"])
    .openapi("HeartbeatStatus");

export const LobbyStatusSchema = z
    .enum(["operational", "degraded", "unavailable", "maintenance", "unknown"])
    .openapi("LobbyStatus");

export const LobbyServiceSchema = z
    .object({
        id: z.uuid(),
        organizationId: z.uuid(),
        projectId: z.uuid(),
        slug: z.string(),
        name: z.string(),
        critical: z.boolean(),
        maintenance: z.boolean(),
        staleAfterSeconds: z.number().int(),
        createdAt: z.iso.datetime(),
        updatedAt: z.iso.datetime(),
    })
    .openapi("LobbyService");

export const LobbyServiceListSchema = z
    .object({
        items: z.array(LobbyServiceSchema),
    })
    .openapi("LobbyServiceList");

export const CreateLobbyServiceSchema = z
    .object({
        slug: slugSchema,
        name: z.string().trim().min(1).max(80),
        critical: z.boolean().optional(),
        maintenance: z.boolean().optional(),
        staleAfterSeconds: z.number().int().min(10).max(3600).optional(),
    })
    .openapi("CreateLobbyService");

export const UpdateLobbyServiceSchema = z
    .object({
        name: z.string().trim().min(1).max(80).optional(),
        critical: z.boolean().optional(),
        maintenance: z.boolean().optional(),
        staleAfterSeconds: z.number().int().min(10).max(3600).optional(),
    })
    .refine(
        (value) =>
            value.name !== undefined ||
            value.critical !== undefined ||
            value.maintenance !== undefined ||
            value.staleAfterSeconds !== undefined,
        { message: "至少提供一个要修改的字段" },
    )
    .openapi("UpdateLobbyService");

export const CredentialSchema = z
    .object({
        id: z.uuid(),
        tokenPrefix: z.string(),
        allowedActions: z.array(z.string()),
        expiresAt: z.iso.datetime().nullable(),
        revokedAt: z.iso.datetime().nullable(),
        lastUsedAt: z.iso.datetime().nullable(),
        createdAt: z.iso.datetime(),
    })
    .openapi("ServiceCredential");

export const CredentialListSchema = z
    .object({
        items: z.array(CredentialSchema),
    })
    .openapi("ServiceCredentialList");

export const CredentialCreatedSchema = CredentialSchema.extend({
    token: z.string(),
}).openapi("ServiceCredentialCreated");

export const CreateCredentialSchema = z
    .object({
        expiresAt: z.iso.datetime().nullable().optional(),
        allowedActions: z.array(z.literal("heartbeat")).min(1).max(1).optional(),
    })
    .openapi("CreateServiceCredential");

export const HeartbeatSchema = z
    .object({
        status: HeartbeatStatusSchema,
        reason: z.string().trim().max(200).optional(),
    })
    .openapi("LobbyHeartbeat");

export const HeartbeatReceiptSchema = z
    .object({
        observedAt: z.iso.datetime(),
        validUntil: z.iso.datetime(),
    })
    .openapi("LobbyHeartbeatReceipt");

export const PublicLobbyServiceSchema = z
    .object({
        slug: z.string(),
        name: z.string(),
        critical: z.boolean(),
        status: z.enum(["operational", "degraded", "unavailable", "maintenance", "unknown"]),
        reason: z.string().nullable(),
        observedAt: z.iso.datetime().nullable(),
        validUntil: z.iso.datetime().nullable(),
    })
    .openapi("PublicLobbyService");

export const PublicLobbyStatusSchema = z
    .object({
        status: LobbyStatusSchema,
        observedAt: z.iso.datetime().nullable(),
        validUntil: z.iso.datetime().nullable(),
        degradedReason: z.string().nullable(),
        services: z.array(PublicLobbyServiceSchema),
    })
    .openapi("PublicLobbyStatus");

export const LobbyParamsSchema = z.object({
    orgId: z.uuid(),
    projectId: z.uuid(),
});

export const LobbyServiceParamsSchema = LobbyParamsSchema.extend({
    serviceId: z.uuid(),
});

export const CredentialParamsSchema = LobbyServiceParamsSchema.extend({
    credentialId: z.uuid(),
});

export const PublicLobbyParamsSchema = z.object({
    org: z.string().min(1).max(63),
    project: z.string().min(1).max(63),
});

export const PublicHeartbeatParamsSchema = PublicLobbyParamsSchema.extend({
    serviceSlug: slugSchema,
});

export type LobbyServiceDto = z.infer<typeof LobbyServiceSchema>;
export type CredentialDto = z.infer<typeof CredentialSchema>;
export type PublicLobbyStatusDto = z.infer<typeof PublicLobbyStatusSchema>;
