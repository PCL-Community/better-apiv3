import { getDb } from "@/infrastructure/db";
import { isUniqueViolation } from "@/infrastructure/db/errors";
import { signingKeys } from "@/infrastructure/db/schema";
import type { SignatureScheme, SigningKeyUsage } from "@/infrastructure/db/schema/enums";
import { ApiError } from "@/infrastructure/http/errors";
import { type ManifestScheme, parseSigningPublicKey } from "@/infrastructure/signing/manifest";
import { inspectOpenPgpPublicKey, type OpenPgpScheme } from "@/infrastructure/signing/openpgp";
import { recordAudit } from "@/modules/audit/service";
import { requireProjectRole } from "@/modules/projects/service";
import { and, desc, eq } from "drizzle-orm";

import type { SigningKeyDto } from "./schemas";

type SigningKeyRow = typeof signingKeys.$inferSelect;

function toDto(row: SigningKeyRow): SigningKeyDto {
    return {
        id: row.id,
        usage: row.usage,
        scheme: row.scheme as SignatureScheme,
        keyId: row.keyId,
        fingerprint: row.fingerprint,
        publicKeyArmor: row.publicKeyArmor ?? null,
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
    usage?: SigningKeyUsage,
): Promise<SigningKeyDto[]> {
    await requireProjectRole(userId, organizationId, projectId, "viewer");
    const rows = await getDb()
        .select()
        .from(signingKeys)
        .where(
            and(
                eq(signingKeys.projectId, projectId),
                ...(
                    usage
                        ? [eq(signingKeys.usage, usage)]
                        : []
                ),
            ),
        )
        .orderBy(desc(signingKeys.createdAt));
    return rows.map(toDto);
}

export async function createSigningKey(
    userId: string,
    organizationId: string,
    projectId: string,
    input: {
        usage?: SigningKeyUsage;
        scheme: SignatureScheme;
        publicKey: string;
    },
    requestId: string | null,
): Promise<SigningKeyDto> {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "owner", db);
    const usage: SigningKeyUsage = input.usage ?? "manifest";

    let keyId: string;
    let publicKeyDer: string;
    let publicKeyArmor: string | null = null;

    if (usage === "manifest" || usage === "sparkle_feed") {
        if (input.scheme !== "ml-dsa-87" && input.scheme !== "rsa-4096") {
            throw ApiError.badRequest(
                "SIGNING_KEY_INVALID",
                "manifest 和 sparkle_feed 仅支持 ml-dsa-87 或 rsa-4096",
            );
        }
        try {
            const parsed = parseSigningPublicKey(input.publicKey, input.scheme as ManifestScheme);
            keyId = parsed.keyId;
            publicKeyDer = parsed.derBase64;
        } catch (error) {
            throw ApiError.badRequest(
                "SIGNING_KEY_INVALID",
                error instanceof Error
                    ? error.message
                    : "公钥不合法",
            );
        }
    } else {
        if (input.scheme !== "openpgp-rsa4096" && input.scheme !== "openpgp-pqc-mldsa87") {
            throw ApiError.badRequest(
                "SIGNING_KEY_INVALID",
                "OpenPGP 用途仅支持 openpgp-rsa4096 或 openpgp-pqc-mldsa87",
            );
        }
        try {
            const inspected = inspectOpenPgpPublicKey(
                input.publicKey,
                input.scheme as OpenPgpScheme,
            );
            keyId = inspected.fingerprint;
            publicKeyDer = inspected.binaryBase64;
            publicKeyArmor = inspected.armored;
        } catch (error) {
            throw ApiError.badRequest(
                "SIGNING_KEY_INVALID",
                error instanceof Error
                    ? error.message
                    : "OpenPGP 公钥不合法",
            );
        }
    }

    try {
        const created = await db.transaction(async (tx) => {
            const [row] = await tx
                .insert(signingKeys)
                .values({
                    organizationId,
                    projectId,
                    usage,
                    scheme: input.scheme,
                    keyId,
                    publicKeyDer,
                    publicKeyArmor,
                    fingerprint: keyId,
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
                metadata: { projectId, usage, scheme: row.scheme, keyId: row.keyId },
                requestId,
            });
            return row;
        });
        return toDto(created);
    } catch (error) {
        if (isUniqueViolation(error)) {
            throw ApiError.conflict("SIGNING_KEY_EXISTS", "该公钥已在此用途下登记");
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
    usage?: SigningKeyUsage,
): Promise<SigningKeyDto> {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "owner", db);
    const updated = await db.transaction(async (tx) => {
        const matches = await tx
            .select()
            .from(signingKeys)
            .where(
                and(
                    eq(signingKeys.projectId, projectId),
                    eq(signingKeys.keyId, keyId),
                    ...(
                        usage
                            ? [eq(signingKeys.usage, usage)]
                            : []
                    ),
                ),
            )
            .for("update");
        if (matches.length === 0) {
            throw ApiError.notFound("SIGNING_KEY_NOT_FOUND", "签名密钥不存在");
        }
        if (matches.length > 1) {
            throw ApiError.conflict(
                "SIGNING_KEY_USAGE_REQUIRED",
                "该公钥同时用于多个用途，请指定 usage 参数",
            );
        }
        const current = matches[0]!;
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
                revokedAt:
                    state === "revoked"
                        ? (
                            current.revokedAt ?? new Date()
                        )
                        : current.revokedAt,
                updatedAt: new Date(),
            })
            .where(eq(signingKeys.id, current.id))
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
            metadata: {
                projectId,
                usage: row.usage,
                keyId,
                previousState: current.state,
                state,
            },
            requestId,
        });
        return row;
    });
    return toDto(updated);
}

export async function getActiveSigningKeys(
    projectId: string,
    usage: "manifest" | "sparkle_feed" = "manifest",
): Promise<Array<{ scheme: ManifestScheme; keyId: string; publicKeyDer: string }>> {
    const rows = await getDb()
        .select({
            scheme: signingKeys.scheme,
            keyId: signingKeys.keyId,
            publicKeyDer: signingKeys.publicKeyDer,
        })
        .from(signingKeys)
        .where(
            and(
                eq(signingKeys.projectId, projectId),
                eq(signingKeys.usage, usage),
                eq(signingKeys.state, "active"),
            ),
        )
        .orderBy(desc(signingKeys.createdAt));
    const selected = new Map<
        ManifestScheme,
        {
            scheme: ManifestScheme;
            keyId: string;
            publicKeyDer: string;
        }
    >();
    for (const row of rows) {
        const scheme = row.scheme as ManifestScheme;
        if (!selected.has(scheme)) {
            selected.set(scheme, { ...row, scheme });
        }
    }
    return Array.from(selected.values());
}
