import { requireLockedOrganizationRole } from "@/modules/access/service";
import { getDb } from "@/infrastructure/db";
import { isUniqueViolation } from "@/infrastructure/db/errors";
import { lobbyServices, serviceCredentials } from "@/infrastructure/db/schema";
import { ApiError } from "@/infrastructure/http/errors";
import { getRedis } from "@/infrastructure/redis";
import { recordAudit } from "@/modules/audit/service";
import { getProjectBySlugs } from "@/modules/projects/queries";
import { requireProjectRole } from "@/modules/projects/service";

import { and, desc, eq, getTableColumns, max } from "drizzle-orm";
import { createHash, randomBytes } from "node:crypto";

import {
    CreateCredentialSchema,
    CreateLobbyServiceSchema,
    HeartbeatSchema,
    type LobbyServiceDto,
    type PublicLobbyStatusDto,
    UpdateLobbyServiceSchema,
} from "./schemas";
import { getHeartbeatStore, type HeartbeatRecord, type HeartbeatStatus } from "./stores";

function toServiceDto(service: typeof lobbyServices.$inferSelect): LobbyServiceDto {
    return {
        id: service.id,
        organizationId: service.organizationId,
        projectId: service.projectId,
        slug: service.slug,
        name: service.name,
        critical: service.critical,
        maintenance: service.maintenance,
        staleAfterSeconds: service.staleAfterSeconds,
        createdAt: service.createdAt.toISOString(),
        updatedAt: service.updatedAt.toISOString(),
    };
}

function toCredentialDto(credential: typeof serviceCredentials.$inferSelect) {
    return {
        id: credential.id,
        tokenPrefix: credential.tokenPrefix,
        allowedActions: credential.allowedActions,
        expiresAt: credential.expiresAt ? credential.expiresAt.toISOString() : null,
        revokedAt: credential.revokedAt ? credential.revokedAt.toISOString() : null,
        lastUsedAt: credential.lastUsedAt ? credential.lastUsedAt.toISOString() : null,
        createdAt: credential.createdAt.toISOString(),
    };
}

function generateToken(): string {
    return `lobby_${randomBytes(32).toString("base64url")}`;
}

function hashToken(token: string): string {
    return createHash("sha256").update(token).digest("hex");
}

function extractBearerToken(header: string | null | undefined): string | null {
    if (!header) {
        return null;
    }
    const [scheme, token] = header.trim().split(/\s+/, 2);
    if (scheme?.toLowerCase() !== "bearer" || !token) {
        return null;
    }
    return token;
}

export async function listLobbyServices(
    userId: string,
    organizationId: string,
    projectId: string,
): Promise<LobbyServiceDto[]> {
    await requireProjectRole(userId, organizationId, projectId, "viewer");
    const rows = await getDb()
        .select()
        .from(lobbyServices)
        .where(eq(lobbyServices.projectId, projectId))
        .orderBy(lobbyServices.createdAt, lobbyServices.id);
    return rows.map(toServiceDto);
}

export async function createLobbyService(
    userId: string,
    organizationId: string,
    projectId: string,
    input: ReturnType<typeof CreateLobbyServiceSchema.parse>,
    requestId: string | null,
): Promise<LobbyServiceDto> {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "editor", db);

    try {
        const created = await db.transaction(async (tx) => {
            await requireLockedOrganizationRole(tx, userId, organizationId, "editor");
            const [service] = await tx
                .insert(lobbyServices)
                .values({
                    organizationId,
                    projectId,
                    slug: input.slug,
                    name: input.name,
                    critical: input.critical ?? false,
                    maintenance: input.maintenance ?? false,
                    staleAfterSeconds: input.staleAfterSeconds ?? 90,
                })
                .returning();

            if (!service) {
                throw new Error("Failed to create lobby service");
            }

            await recordAudit(tx, {
                organizationId,
                actorUserId: userId,
                action: "lobby.service_created",
                targetType: "lobby_service",
                targetId: service.id,
                metadata: { projectId, slug: service.slug, critical: service.critical },
                requestId,
            });

            return service;
        });

        return toServiceDto(created);
    } catch (error) {
        if (isUniqueViolation(error)) {
            throw ApiError.conflict("SERVICE_EXISTS", "服务 slug 已存在");
        }
        throw error;
    }
}

export async function updateLobbyService(
    userId: string,
    organizationId: string,
    projectId: string,
    serviceId: string,
    input: ReturnType<typeof UpdateLobbyServiceSchema.parse>,
    requestId: string | null,
): Promise<LobbyServiceDto> {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "editor", db);

    const [current] = await db
        .select()
        .from(lobbyServices)
        .where(and(eq(lobbyServices.projectId, projectId), eq(lobbyServices.id, serviceId)))
        .limit(1);

    if (!current) {
        throw ApiError.notFound("SERVICE_NOT_FOUND", "大厅服务不存在");
    }

    const updated = await db.transaction(async (tx) => {
        await requireLockedOrganizationRole(tx, userId, organizationId, "editor");
        const patch: Partial<typeof lobbyServices.$inferInsert> = { updatedAt: new Date() };
        if (input.name !== undefined) {
            patch.name = input.name;
        }
        if (input.critical !== undefined) {
            patch.critical = input.critical;
        }
        if (input.maintenance !== undefined) {
            patch.maintenance = input.maintenance;
        }
        if (input.staleAfterSeconds !== undefined) {
            patch.staleAfterSeconds = input.staleAfterSeconds;
        }

        const [service] = await tx
            .update(lobbyServices)
            .set(patch)
            .where(and(eq(lobbyServices.projectId, projectId), eq(lobbyServices.id, serviceId)))
            .returning();

        if (!service) {
            throw ApiError.notFound("SERVICE_NOT_FOUND", "大厅服务不存在");
        }

        await recordAudit(tx, {
            organizationId,
            actorUserId: userId,
            action: "lobby.service_updated",
            targetType: "lobby_service",
            targetId: serviceId,
            metadata: { projectId, fields: Object.keys(input) },
            requestId,
        });

        return service;
    });

    return toServiceDto(updated);
}

export async function deleteLobbyService(
    userId: string,
    organizationId: string,
    projectId: string,
    serviceId: string,
    requestId: string | null,
): Promise<void> {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "editor", db);

    await db.transaction(async (tx) => {
        await requireLockedOrganizationRole(tx, userId, organizationId, "editor");
        const [deleted] = await tx
            .delete(lobbyServices)
            .where(and(eq(lobbyServices.projectId, projectId), eq(lobbyServices.id, serviceId)))
            .returning({ id: lobbyServices.id, slug: lobbyServices.slug });

        if (!deleted) {
            throw ApiError.notFound("SERVICE_NOT_FOUND", "大厅服务不存在");
        }

        await recordAudit(tx, {
            organizationId,
            actorUserId: userId,
            action: "lobby.service_deleted",
            targetType: "lobby_service",
            targetId: deleted.id,
            metadata: { projectId, slug: deleted.slug },
            requestId,
        });
    });
    await getHeartbeatStore()
        .delete(serviceId)
        .catch(() => undefined);
}

export async function listLobbyCredentials(
    userId: string,
    organizationId: string,
    projectId: string,
    serviceId: string,
) {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "maintainer", db);

    const [service] = await db
        .select({ id: lobbyServices.id })
        .from(lobbyServices)
        .where(and(eq(lobbyServices.projectId, projectId), eq(lobbyServices.id, serviceId)))
        .limit(1);

    if (!service) {
        throw ApiError.notFound("SERVICE_NOT_FOUND", "大厅服务不存在");
    }

    const rows = await db
        .select()
        .from(serviceCredentials)
        .where(eq(serviceCredentials.serviceId, serviceId))
        .orderBy(desc(serviceCredentials.createdAt), desc(serviceCredentials.id));

    return rows.map(toCredentialDto);
}

export async function createLobbyCredential(
    userId: string,
    organizationId: string,
    projectId: string,
    serviceId: string,
    input: ReturnType<typeof CreateCredentialSchema.parse>,
    requestId: string | null,
) {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "maintainer", db);

    const [service] = await db
        .select()
        .from(lobbyServices)
        .where(and(eq(lobbyServices.projectId, projectId), eq(lobbyServices.id, serviceId)))
        .limit(1);

    if (!service) {
        throw ApiError.notFound("SERVICE_NOT_FOUND", "大厅服务不存在");
    }

    const expiresAt = input.expiresAt ? new Date(input.expiresAt) : null;
    if (expiresAt && expiresAt <= new Date()) {
        throw ApiError.badRequest("INVALID_EXPIRY", "凭证过期时间必须晚于当前时间");
    }

    const token = generateToken();
    const tokenHash = hashToken(token);
    const tokenPrefix = token.slice(0, 12);

    const created = await db.transaction(async (tx) => {
        await requireLockedOrganizationRole(tx, userId, organizationId, "maintainer");
        const [credential] = await tx
            .insert(serviceCredentials)
            .values({
                organizationId,
                projectId,
                serviceId,
                tokenHash,
                tokenPrefix,
                allowedActions: input.allowedActions ?? ["heartbeat"],
                expiresAt,
            })
            .returning();

        if (!credential) {
            throw new Error("Failed to create service credential");
        }

        await recordAudit(tx, {
            organizationId,
            actorUserId: userId,
            action: "lobby.credential_created",
            targetType: "service_credential",
            targetId: credential.id,
            metadata: { projectId, serviceId, expiresAt: expiresAt?.toISOString() ?? null },
            requestId,
        });

        return credential;
    });

    return {
        ...toCredentialDto(created),
        token,
    };
}

export async function revokeLobbyCredential(
    userId: string,
    organizationId: string,
    projectId: string,
    serviceId: string,
    credentialId: string,
    requestId: string | null,
): Promise<void> {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "maintainer", db);

    await db.transaction(async (tx) => {
        await requireLockedOrganizationRole(tx, userId, organizationId, "maintainer");
        const [credential] = await tx
            .update(serviceCredentials)
            .set({ revokedAt: new Date() })
            .where(
                and(
                    eq(serviceCredentials.projectId, projectId),
                    eq(serviceCredentials.serviceId, serviceId),
                    eq(serviceCredentials.id, credentialId),
                ),
            )
            .returning({ id: serviceCredentials.id });

        if (!credential) {
            throw ApiError.notFound("CREDENTIAL_NOT_FOUND", "凭证不存在");
        }

        await recordAudit(tx, {
            organizationId,
            actorUserId: userId,
            action: "lobby.credential_revoked",
            targetType: "service_credential",
            targetId: credential.id,
            metadata: { projectId, serviceId },
            requestId,
        });
    });
}

export async function recordHeartbeat(input: {
    orgSlug: string;
    projectSlug: string;
    serviceSlug: string;
    authorization: string | null;
    body: ReturnType<typeof HeartbeatSchema.parse>;
}): Promise<{ observedAt: string; validUntil: string }> {
    const db = getDb();
    const project = await getProjectBySlugs(db, input.orgSlug, input.projectSlug);
    if (!project) {
        throw ApiError.notFound("PROJECT_NOT_FOUND", "项目不存在");
    }

    const [service] = await db
        .select()
        .from(lobbyServices)
        .where(
            and(eq(lobbyServices.projectId, project.id), eq(lobbyServices.slug, input.serviceSlug)),
        )
        .limit(1);

    if (!service) {
        throw ApiError.notFound("SERVICE_NOT_FOUND", "大厅服务不存在");
    }

    const token = extractBearerToken(input.authorization);
    if (!token) {
        throw ApiError.unauthorized("缺少有效的服务凭证");
    }

    const tokenHash = hashToken(token);
    const [credential] = await db
        .select()
        .from(serviceCredentials)
        .where(eq(serviceCredentials.tokenHash, tokenHash))
        .limit(1);

    const now = new Date();
    if (
        !credential
        || credential.projectId !== project.id
        || credential.serviceId !== service.id
        || credential.revokedAt
        || (credential.expiresAt && credential.expiresAt <= now)
        || !credential.allowedActions.includes("heartbeat")
    ) {
        throw new ApiError(401, "CREDENTIAL_INVALID", "服务凭证无效或已过期");
    }

    const store = getHeartbeatStore();

    const redis = process.env.NODE_ENV === "test" ? null : getRedis();
    if (redis) {
        try {
            const limited = await redis.set(`lobby:rate:${credential.id}`, "1", "EX", 5, "NX");
            if (limited === null) {
                throw ApiError.tooManyRequests("心跳过于频繁", 5);
            }
        } catch (error) {
            if (error instanceof ApiError) {
                throw error;
            }
            throw ApiError.unavailable("HEARTBEAT_STORE_UNAVAILABLE", "心跳存储暂不可用");
        }
    }

    const observedAt = new Date();
    const validUntil = new Date(observedAt.getTime() + service.staleAfterSeconds * 1000);
    const heartbeat: HeartbeatRecord = {
        status: input.body.status as HeartbeatStatus,
        reason: input.body.reason ?? null,
        observedAt: observedAt.toISOString(),
        validUntil: validUntil.toISOString(),
    };

    try {
        await store.set(service.id, heartbeat, service.staleAfterSeconds + 86_400);
    } catch {
        throw ApiError.unavailable("HEARTBEAT_STORE_UNAVAILABLE", "心跳存储暂不可用");
    }

    await db
        .update(serviceCredentials)
        .set({ lastUsedAt: observedAt })
        .where(eq(serviceCredentials.id, credential.id))
        .catch(() => undefined);

    return {
        observedAt: heartbeat.observedAt,
        validUntil: heartbeat.validUntil,
    };
}

type ServiceStatus = PublicLobbyStatusDto["services"][number];

export function aggregateLobbyStatus(
    services: Pick<ServiceStatus, "critical" | "status">[],
): PublicLobbyStatusDto["status"] {
    if (services.some((s) => s.critical && s.status === "maintenance")) {
        return "maintenance";
    }
    if (services.some((s) => s.critical && s.status === "unavailable")) {
        return "unavailable";
    }
    if (services.some((s) => s.status !== "operational" && s.status !== "unknown")) {
        return "degraded";
    }
    return !services.length || services.some((s) => s.status === "unknown")
        ? "unknown"
        : "operational";
}

export async function getPublicLobbyStatus(
    orgSlug: string,
    projectSlug: string,
): Promise<{ status: PublicLobbyStatusDto; cacheable: boolean }> {
    const db = getDb();
    const project = await getProjectBySlugs(db, orgSlug, projectSlug);
    if (!project) {
        throw ApiError.notFound("PROJECT_NOT_FOUND", "项目不存在");
    }

    const services = await db
        .select({
            ...getTableColumns(lobbyServices),
            lastReport: max(serviceCredentials.lastUsedAt),
        })
        .from(lobbyServices)
        .leftJoin(serviceCredentials, eq(serviceCredentials.serviceId, lobbyServices.id))
        .where(eq(lobbyServices.projectId, project.id))
        .groupBy(lobbyServices.id)
        .orderBy(lobbyServices.createdAt, lobbyServices.id);

    const heartbeats = services.length
        ? await getHeartbeatStore()
              .getMany(services.map((s) => s.id))
              .catch(() => null)
        : new Map<string, HeartbeatRecord>();
    const now = Date.now();
    const publicServices = services.map((service): ServiceStatus => {
        const heartbeat = heartbeats?.get(service.id);
        const observedAt = heartbeat?.observedAt ?? service.lastReport?.toISOString() ?? null;
        const deadline = observedAt && Date.parse(observedAt) + service.staleAfterSeconds * 1000;
        const expired = heartbeats && deadline && deadline <= now;
        const status = service.maintenance
            ? "maintenance"
            : expired
              ? "unavailable"
              : (heartbeat?.status ?? "unknown");
        return {
            slug: service.slug,
            name: service.name,
            critical: service.critical,
            status,
            reason: service.maintenance
                ? null
                : expired
                  ? "heartbeat_timeout"
                  : (heartbeat?.reason ?? null),
            observedAt,
            validUntil: deadline ? new Date(deadline).toISOString() : null,
        };
    });
    const observed = publicServices.flatMap((s) =>
        s.observedAt ? [Date.parse(s.observedAt)] : [],
    );
    const deadlines = publicServices.flatMap((s) =>
        s.validUntil && Date.parse(s.validUntil) > now ? [Date.parse(s.validUntil)] : [],
    );
    const status = aggregateLobbyStatus(publicServices);
    const reason =
        status === "unavailable" || status === "degraded"
            ? (publicServices.find((s) => s.critical && s.status === status && s.reason)?.reason
              ?? (status === "degraded"
                  ? publicServices.find((s) => s.status !== "operational" && s.reason)?.reason
                  : null))
            : null;
    const nextRefresh = (Math.floor(now / 10_000) + 2) * 10_000;
    return {
        status: {
            status,
            observedAt: observed.length ? new Date(Math.max(...observed)).toISOString() : null,
            validUntil: new Date(Math.min(nextRefresh, ...deadlines)).toISOString(),
            degradedReason: services.length
                ? !heartbeats && status === "unknown"
                    ? "heartbeat_store_unavailable"
                    : (reason ?? null)
                : "no_services",
            services: publicServices,
        },
        cacheable: heartbeats !== null,
    };
}
