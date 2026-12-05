import { getDb } from "@/infrastructure/db";
import { isUniqueViolation } from "@/infrastructure/db/errors";
import { signingKeys } from "@/infrastructure/db/schema";
import { ApiError } from "@/infrastructure/http/errors";
import { type ManifestScheme, parseSigningPublicKey } from "@/infrastructure/signing/manifest";
import { recordAudit } from "@/modules/audit/service";
import { requireProjectRole } from "@/modules/projects/service";
import { and, desc, eq } from "drizzle-orm";

import type { SigningKeyDto } from "./schemas";

type SigningKeyRow = typeof signingKeys.$inferSelect;

function toDto(row: SigningKeyRow): SigningKeyDto {
    return {
        id: row.id,
        scheme: row.scheme as ManifestScheme,
        keyId: row.keyId,
        fingerprint: row.fingerprint,
        state: row.state,
        validFrom: row.validFrom.toISOString(),
        validTo: row.validTo?.toISOString() ?? null,
        revokedAt: row.revokedAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
    };
}

export async function listSigningKeys(
    userId: string,
    organizationId: string,
    projectId: string,
): Promise<SigningKeyDto[]> {
    await requireProjectRole(userId, organizationId, projectId, "viewer");
    const rows = await getDb()
        .select()
        .from(signingKeys)
        .where(eq(signingKeys.projectId, projectId))
        .orderBy(desc(signingKeys.createdAt));
    return rows.map(toDto);
}

export async function createSigningKey(
    userId: string,
    organizationId: string,
    projectId: string,
    input: { scheme: ManifestScheme; publicKey: string },
    requestId: string | null,
): Promise<SigningKeyDto> {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "owner", db);
    let parsed;
    try {
        parsed = parseSigningPublicKey(input.publicKey, input.scheme);
    } catch (error) {
        throw ApiError.badRequest(
            "SIGNING_KEY_INVALID",
            error instanceof Error
                ? error.message
                : "公钥不合法",
        );
    }

    try {
        const created = await db.transaction(async (tx) => {
            const [row] = await tx
                .insert(signingKeys)
                .values({
                    organizationId,
                    projectId,
                    scheme: input.scheme,
                    keyId: parsed.keyId,
                    publicKeyDer: parsed.derBase64,
                    fingerprint: parsed.keyId,
                    createdBy: userId,
                })
                .returning();
            if (!row) {
                throw new Error("Failed to create signing key");
            }
            await recordAudit(tx, {
                organizationId,
                actorUserId: userId,
                action: "signing_key.created",
                targetType: "signing_key",
                targetId: row.id,
                metadata: { projectId, scheme: row.scheme, keyId: row.keyId },
                requestId,
            });
            return row;
        });
        return toDto(created);
    } catch (error) {
        if (isUniqueViolation(error)) {
            throw ApiError.conflict("SIGNING_KEY_EXISTS", "该公钥已登记");
        }
        throw error;
    }
}

export async function updateSigningKey(
    userId: string,
    organizationId: string,
    projectId: string,
    keyId: string,
    state: "active" | "retired" | "revoked",
    requestId: string | null,
): Promise<SigningKeyDto> {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "owner", db);
    const updated = await db.transaction(async (tx) => {
        const [current] = await tx
            .select()
            .from(signingKeys)
            .where(and(eq(signingKeys.projectId, projectId), eq(signingKeys.keyId, keyId)))
            .for("update");
        if (!current) {
            throw ApiError.notFound("SIGNING_KEY_NOT_FOUND", "签名密钥不存在");
        }
        if (current.state === "revoked" && state !== "revoked") {
            throw ApiError.conflict(
                "SIGNING_KEY_STATE_INVALID",
                "已撤销的签名公钥不可重新激活或退回",
            );
        }
        if (current.state === "retired" && state === "active") {
            throw ApiError.conflict(
                "SIGNING_KEY_STATE_INVALID",
                "已退役的签名公钥不可重新设为 active",
            );
        }
        const [row] = await tx
            .update(signingKeys)
            .set({
                state,
                revokedAt: state === "revoked"
                    ? (
                        current.revokedAt ?? new Date()
                    )
                    : current.revokedAt,
                updatedAt: new Date(),
            })
            .where(and(eq(signingKeys.projectId, projectId), eq(signingKeys.keyId, keyId)))
            .returning();
        if (!row) {
            throw ApiError.notFound("SIGNING_KEY_NOT_FOUND", "签名密钥不存在");
        }
        await recordAudit(tx, {
            organizationId,
            actorUserId: userId,
            action: "signing_key.updated",
            targetType: "signing_key",
            targetId: row.id,
            metadata: { projectId, keyId, previousState: current.state, state },
            requestId,
        });
        return row;
    });
    return toDto(updated);
}

export async function getActiveSigningKeys(
    projectId: string,
): Promise<Array<{ scheme: ManifestScheme; keyId: string; publicKeyDer: string }>> {
    const rows = await getDb()
        .select({
            scheme: signingKeys.scheme,
            keyId: signingKeys.keyId,
            publicKeyDer: signingKeys.publicKeyDer,
        })
        .from(signingKeys)
        .where(and(eq(signingKeys.projectId, projectId), eq(signingKeys.state, "active")))
        .orderBy(desc(signingKeys.createdAt));
    const selected = new Map<ManifestScheme, {
        scheme: ManifestScheme;
        keyId: string;
        publicKeyDer: string
    }>();
    for (const row of rows) {
        const scheme = row.scheme as ManifestScheme;
        if (!selected.has(scheme)) {
            selected.set(scheme, { ...row, scheme });
        }
    }
    return Array.from(selected.values());
}
