import { redactEndpointUrl, splitMirrorEndpoint } from "@/infrastructure/crypto/secrets";
import { getDb } from "@/infrastructure/db";
import { isUniqueViolation } from "@/infrastructure/db/errors";
import { storageMirrors } from "@/infrastructure/db/schema";
import { ApiError } from "@/infrastructure/http/errors";

import { assertSafeHostnameSyntax } from "@/infrastructure/http/ssrf";
import { recordAudit } from "@/modules/audit/service";
import { requireProjectRole } from "@/modules/projects/service";
import { and, eq } from "drizzle-orm";

import type {
    CreateStorageMirrorInput,
    StorageMirrorDto,
    UpdateStorageMirrorInput,
} from "./schemas";

function toMirrorDto(mirror: typeof storageMirrors.$inferSelect): StorageMirrorDto {
    return {
        id: mirror.id,
        organizationId: mirror.organizationId,
        projectId: mirror.projectId,
        name: mirror.name,
        kind: mirror.kind,
        endpoint: redactEndpointUrl(mirror.endpoint),
        hasCredentials: Boolean(mirror.endpointCredentialsEncrypted),
        publicBaseUrl: mirror.publicBaseUrl,
        groupName: mirror.groupName,
        priority: mirror.priority,
        required: mirror.required,
        enabled: mirror.enabled,
        createdAt: mirror.createdAt.toISOString(),
        updatedAt: mirror.updatedAt.toISOString(),
    };
}

function validateMirror(kind: string, endpoint: string | null, publicBaseUrl: string): void {
    if (!publicBaseUrl.startsWith("https://")) {
        throw ApiError.badRequest("MIRROR_URL_NOT_HTTPS", "public_base_url 必须是 HTTPS");
    }
    let parsedPublic: URL;
    try {
        parsedPublic = new URL(publicBaseUrl);
    } catch {
        throw ApiError.badRequest("MIRROR_URL_INVALID", "public_base_url 格式不合法");
    }
    assertSafeHostnameSyntax(parsedPublic.hostname);

    if (kind === "ftp") {
        if (!endpoint) {
            throw ApiError.badRequest("MIRROR_ENDPOINT_REQUIRED", "FTP 镜像必须提供 endpoint");
        }
        if (!endpoint.startsWith("ftps://") && !endpoint.startsWith("sftp://")) {
            throw ApiError.badRequest("MIRROR_ENDPOINT_INSECURE", "只允许 ftps:// 或 sftp://");
        }
        let parsedEndpoint: URL;
        try {
            parsedEndpoint = new URL(endpoint);
        } catch {
            throw ApiError.badRequest("MIRROR_ENDPOINT_INVALID", "镜像 endpoint 格式不合法");
        }
        assertSafeHostnameSyntax(parsedEndpoint.hostname);
    }
}

function endpointTargetChanged(previous: string | null, next: string): boolean {
    if (!previous) {
        return false;
    }
    try {
        const prevUrl = new URL(previous);
        const nextUrl = new URL(next);
        return (
            prevUrl.protocol !== nextUrl.protocol ||
            prevUrl.hostname.toLowerCase() !== nextUrl.hostname.toLowerCase() ||
            prevUrl.port !== nextUrl.port
        );
    } catch {
        return true;
    }
}

export async function listStorageMirrors(
    userId: string,
    organizationId: string,
    projectId: string,
): Promise<StorageMirrorDto[]> {
    await requireProjectRole(userId, organizationId, projectId, "viewer");
    const rows = await getDb()
        .select()
        .from(storageMirrors)
        .where(eq(storageMirrors.projectId, projectId))
        .orderBy(storageMirrors.priority, storageMirrors.createdAt);
    return rows.map(toMirrorDto);
}

export async function createStorageMirror(
    userId: string,
    organizationId: string,
    projectId: string,
    input: CreateStorageMirrorInput,
    requestId: string | null,
): Promise<StorageMirrorDto> {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "editor", db);

    const rawEndpoint = input.endpoint ?? null;
    validateMirror(input.kind, rawEndpoint, input.publicBaseUrl);
    const split = rawEndpoint
        ? splitMirrorEndpoint(rawEndpoint)
        : null;

    try {
        const created = await db.transaction(async (tx) => {
            const [mirror] = await tx
                .insert(storageMirrors)
                .values({
                    organizationId,
                    projectId,
                    name: input.name,
                    kind: input.kind,
                    endpoint: split
                        ? split.sanitizedEndpoint
                        : null,
                    endpointCredentialsEncrypted: split
                        ? split.credentialsEncrypted
                        : null,
                    publicBaseUrl: input.publicBaseUrl.replace(/\/+$/, ""),
                    groupName: input.groupName,
                    priority: input.priority ?? 100,
                    required: input.required ?? false,
                    enabled: input.enabled ?? true,
                })
                .returning();

            if (!mirror) {
                throw new Error("Failed to create storage mirror");
            }

            await recordAudit(tx, {
                organizationId,
                actorUserId: userId,
                action: "storage_mirror.created",
                targetType: "storage_mirror",
                targetId: mirror.id,
                metadata: { projectId, name: mirror.name, kind: mirror.kind },
                requestId,
            });

            return mirror;
        });

        return toMirrorDto(created);
    } catch (error) {
        if (isUniqueViolation(error)) {
            throw ApiError.conflict("MIRROR_EXISTS", "镜像名称已存在");
        }
        throw error;
    }
}

export async function updateStorageMirror(
    userId: string,
    organizationId: string,
    projectId: string,
    mirrorId: string,
    input: UpdateStorageMirrorInput,
    requestId: string | null,
): Promise<StorageMirrorDto> {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "editor", db);

    const [current] = await db
        .select()
        .from(storageMirrors)
        .where(and(eq(storageMirrors.projectId, projectId), eq(storageMirrors.id, mirrorId)))
        .limit(1);

    if (!current) {
        throw ApiError.notFound("MIRROR_NOT_FOUND", "镜像不存在");
    }

    const nextEndpoint = input.endpoint === undefined
        ? current.endpoint
        : input.endpoint;
    const nextPublicBaseUrl = (
        input.publicBaseUrl === undefined
            ? current.publicBaseUrl
            : input.publicBaseUrl
    ).replace(/\/+$/, "");
    validateMirror(current.kind, nextEndpoint, nextPublicBaseUrl);

    try {
        const updated = await db.transaction(async (tx) => {
            const patch: Partial<typeof storageMirrors.$inferInsert> = { updatedAt: new Date() };
            if (input.name !== undefined) {
                patch.name = input.name;
            }
            if (input.endpoint !== undefined) {
                if (input.endpoint === null) {
                    patch.endpoint = null;
                    patch.endpointCredentialsEncrypted = null;
                } else {
                    const split = splitMirrorEndpoint(input.endpoint);
                    patch.endpoint = split.sanitizedEndpoint;
                    if (split.hasCredentials) {
                        patch.endpointCredentialsEncrypted = split.credentialsEncrypted;
                    } else if (endpointTargetChanged(current.endpoint, split.sanitizedEndpoint)) {
                        // Never reuse old credentials when host, port, or protocol changes.
                        patch.endpointCredentialsEncrypted = null;
                    }
                }
            }
            if (input.publicBaseUrl !== undefined) {
                patch.publicBaseUrl = nextPublicBaseUrl;
            }
            if (input.groupName !== undefined) {
                patch.groupName = input.groupName;
            }
            if (input.priority !== undefined) {
                patch.priority = input.priority;
            }
            if (input.required !== undefined) {
                patch.required = input.required;
            }
            if (input.enabled !== undefined) {
                patch.enabled = input.enabled;
            }

            const [mirror] = await tx
                .update(storageMirrors)
                .set(patch)
                .where(and(
                    eq(storageMirrors.projectId, projectId),
                    eq(storageMirrors.id, mirrorId),
                ))
                .returning();

            if (!mirror) {
                throw ApiError.notFound("MIRROR_NOT_FOUND", "镜像不存在");
            }

            await recordAudit(tx, {
                organizationId,
                actorUserId: userId,
                action: "storage_mirror.updated",
                targetType: "storage_mirror",
                targetId: mirrorId,
                metadata: { projectId, fields: Object.keys(input) },
                requestId,
            });

            return mirror;
        });

        return toMirrorDto(updated);
    } catch (error) {
        if (isUniqueViolation(error)) {
            throw ApiError.conflict("MIRROR_EXISTS", "镜像名称已存在");
        }
        throw error;
    }
}

export async function deleteStorageMirror(
    userId: string,
    organizationId: string,
    projectId: string,
    mirrorId: string,
    requestId: string | null,
): Promise<void> {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "editor", db);

    await db.transaction(async (tx) => {
        const [deleted] = await tx
            .delete(storageMirrors)
            .where(and(eq(storageMirrors.projectId, projectId), eq(storageMirrors.id, mirrorId)))
            .returning({ id: storageMirrors.id, name: storageMirrors.name });

        if (!deleted) {
            throw ApiError.notFound("MIRROR_NOT_FOUND", "镜像不存在");
        }

        await recordAudit(tx, {
            organizationId,
            actorUserId: userId,
            action: "storage_mirror.deleted",
            targetType: "storage_mirror",
            targetId: deleted.id,
            metadata: { projectId, name: deleted.name },
            requestId,
        });
    });
}
