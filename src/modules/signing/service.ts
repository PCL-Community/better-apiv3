import { type Database, getDb } from "@/infrastructure/db";
import { isUniqueViolation } from "@/infrastructure/db/errors";
import { channelRepoMemberships, repoPackages, signingKeys } from "@/infrastructure/db/schema";
import type { SignatureScheme, SigningKeyUsage } from "@/infrastructure/db/schema/enums";
import { ApiError } from "@/infrastructure/http/errors";
import { parseSigningPublicKey } from "@/infrastructure/signing/manifest";
import { inspectOpenPgpPublicKey } from "@/infrastructure/signing/openpgp";
import { bumpOrganizationPolicy, requireLockedOrganizationRole } from "@/modules/access/service";
import { recordAudit } from "@/modules/audit/service";
import { requireProjectRole } from "@/modules/projects/service";
import { and, desc, eq, isNull } from "drizzle-orm";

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

async function rpmDependencies(db: Pick<Database, "select">, projectId: string) {
    const active = await db
        .select({ fingerprint: signingKeys.fingerprint })
        .from(signingKeys)
        .where(
            and(
                eq(signingKeys.projectId, projectId),
                eq(signingKeys.usage, "rpm_package"),
                eq(signingKeys.state, "active"),
            ),
        );
    const keys = new Set(active.map((row) => row.fingerprint.toUpperCase()));
    const packages = await db
        .select({
            name: repoPackages.fileName,
            signatures: repoPackages.rpmSigFingerprints,
        })
        .from(repoPackages)
        .innerJoin(
            channelRepoMemberships,
            eq(channelRepoMemberships.repoPackageId, repoPackages.id),
        )
        .where(
            and(
                eq(repoPackages.projectId, projectId),
                eq(repoPackages.format, "rpm"),
                eq(repoPackages.state, "verified"),
                isNull(channelRepoMemberships.removedAt),
            ),
        );
    const result = new Map<string, Set<string>>();
    for (const pkg of packages) {
        const signatures = [
            ...new Set(pkg.signatures.map((fp) => fp.toUpperCase()).filter((fp) => keys.has(fp))),
        ];
        if (signatures.length !== 1) {
            continue;
        }
        const id = signatures[0]!;
        const names = result.get(id) ?? new Set<string>();
        names.add(pkg.name);
        result.set(id, names);
    }
    return result;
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
                ...(usage ? [eq(signingKeys.usage, usage)] : []),
            ),
        )
        .orderBy(desc(signingKeys.createdAt));
    if (!rows.some((key) => key.usage === "rpm_package" && key.state === "active")) {
        return rows.map(toDto);
    }
    const dependencies = await rpmDependencies(getDb(), projectId);
    return rows.map((key) =>
        key.usage === "rpm_package"
            ? {
                  ...toDto(key),
                  dependentPackages: [
                      ...(dependencies.get(key.fingerprint.toUpperCase()) ?? []),
                  ].sort(),
              }
            : toDto(key),
    );
}

export async function createSigningKey(
    userId: string,
    organizationId: string,
    projectId: string,
    input: {
        usage: SigningKeyUsage;
        scheme: SignatureScheme;
        publicKey: string;
    },
    requestId: string | null,
): Promise<SigningKeyDto> {
    const db = getDb();
    await requireProjectRole(userId, organizationId, projectId, "owner", db);
    const { usage } = input;

    let keyId: string;
    let publicKeyDer: string;
    let publicKeyArmor: string | null = null;

    if (usage === "sparkle_feed") {
        if (input.scheme !== "ml-dsa-87" && input.scheme !== "rsa-4096") {
            throw ApiError.badRequest(
                "SIGNING_KEY_INVALID",
                "Sparkle 仅支持 ml-dsa-87 或 rsa-4096",
            );
        }
        try {
            const parsed = parseSigningPublicKey(input.publicKey, input.scheme);
            keyId = parsed.keyId;
            publicKeyDer = parsed.derBase64;
        } catch (error) {
            throw ApiError.badRequest(
                "SIGNING_KEY_INVALID",
                error instanceof Error ? error.message : "公钥不合法",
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
            const inspected = inspectOpenPgpPublicKey(input.publicKey, input.scheme);
            keyId = inspected.fingerprint;
            publicKeyDer = inspected.binaryBase64;
            publicKeyArmor = inspected.armored;
        } catch (error) {
            throw ApiError.badRequest(
                "SIGNING_KEY_INVALID",
                error instanceof Error ? error.message : "OpenPGP 公钥不合法",
            );
        }
    }

    try {
        const created = await db.transaction(async (tx) => {
            await requireLockedOrganizationRole(tx, userId, organizationId, "owner", "update");
            await bumpOrganizationPolicy(tx, organizationId);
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
        await requireLockedOrganizationRole(tx, userId, organizationId, "owner", "update");
        await bumpOrganizationPolicy(tx, organizationId);
        if (!usage || usage === "rpm_package") {
            await tx
                .select({ id: signingKeys.id })
                .from(signingKeys)
                .where(
                    and(eq(signingKeys.projectId, projectId), eq(signingKeys.usage, "rpm_package")),
                )
                .orderBy(signingKeys.id)
                .for("update");
        }
        const matches = await tx
            .select()
            .from(signingKeys)
            .where(
                and(
                    eq(signingKeys.projectId, projectId),
                    eq(signingKeys.keyId, keyId),
                    ...(usage ? [eq(signingKeys.usage, usage)] : []),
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
        if (
            state === "retired"
            && current.usage === "rpm_package"
            && (await rpmDependencies(tx, projectId)).has(current.fingerprint.toUpperCase())
        ) {
            throw ApiError.conflict(
                "RPM_PACKAGE_KEY_IN_USE",
                "仍有正在分发的 RPM 软件包只由此公钥签名，请先替换或撤下软件包",
            );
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
                revokedAt:
                    state === "revoked" ? (current.revokedAt ?? new Date()) : current.revokedAt,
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
