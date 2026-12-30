import { getDb } from "@/infrastructure/db";
import {
    accessRules,
    account,
    organizationMembers,
    organizationRoleGrants,
    organizations,
    user,
} from "@/infrastructure/db/schema";
import { ApiError } from "@/infrastructure/http/errors";
import {
    countEffectiveOwners,
    getExplicitMembership,
    getRoleGrants,
    listAccessibleOrganizations,
    listOrganizationAccess,
    type MemberAccess,
} from "@/modules/access/queries";
import { highestRole, type OrgRole } from "@/modules/access/roles";
import { notifyAccessChange, notifyRuleRemoved } from "@/modules/access/notifications";
import {
    bumpMemberAccess,
    bumpOrganizationPolicy,
    bumpRemovedGrants,
    revokeOrphanSessions,
} from "@/modules/access/versions";
import {
    requireOrganizationRole,
    requireLockedOrganizationRole,
    getOrganizationRole,
} from "@/modules/access/service";
import { recordAudit } from "@/modules/audit/service";
import { and, eq } from "drizzle-orm";

import type {
    CreateAccessRuleInput,
    CreateMemberInput,
    UpdateMemberInput,
    UpdateOrganizationInput,
} from "./types";

function iso(value: Date | null): string | null {
    return value ? value.toISOString() : null;
}

export function toOrganizationDto(organization: typeof organizations.$inferSelect, role: OrgRole) {
    return {
        id: organization.id,
        slug: organization.slug,
        name: organization.name,
        policyVersion: organization.policyVersion,
        role,
        createdAt: organization.createdAt.toISOString(),
        updatedAt: organization.updatedAt.toISOString(),
    };
}

export function toMemberDto(member: MemberAccess) {
    return {
        userId: member.userId,
        name: member.name,
        email: member.email,
        image: member.image,
        explicitRole: member.explicitRole,
        grantRoles: member.grantRoles,
        effectiveRole: member.effectiveRole,
        disabledAt: iso(member.disabledAt),
        createdAt: iso(member.createdAt),
        lastVerifiedAt: iso(member.lastVerifiedAt),
    };
}

export async function listOrganizations(userId: string) {
    const rows = await listAccessibleOrganizations(getDb(), userId);
    const results = [];
    for (const row of rows) {
        const role = row.refresh
            ? await getOrganizationRole(userId, row.organization.id)
            : row.role;
        if (role) {
            results.push(toOrganizationDto(row.organization, role));
        }
    }
    return results;
}

export async function getOrganization(userId: string, organizationId: string) {
    const role = await getOrganizationRole(userId, organizationId);
    if (!role) {
        throw ApiError.notFound("ORGANIZATION_NOT_FOUND", "组织不存在");
    }
    const [organization] = await getDb()
        .select()
        .from(organizations)
        .where(eq(organizations.id, organizationId))
        .limit(1);

    if (!organization) {
        throw ApiError.notFound("ORGANIZATION_NOT_FOUND", "组织不存在");
    }

    return toOrganizationDto(organization, role);
}

export async function updateOrganization(
    userId: string,
    organizationId: string,
    input: UpdateOrganizationInput,
    requestId: string | null,
) {
    const db = getDb();
    const { role } = await requireOrganizationRole(userId, organizationId, "owner", db);

    const updated = await db.transaction(async (tx) => {
        await requireLockedOrganizationRole(tx, userId, organizationId, "owner", "update");
        const [row] = await tx
            .update(organizations)
            .set({ name: input.name, updatedAt: new Date() })
            .where(eq(organizations.id, organizationId))
            .returning();

        if (!row) {
            throw ApiError.notFound("ORGANIZATION_NOT_FOUND", "组织不存在");
        }

        await recordAudit(tx, {
            organizationId,
            actorUserId: userId,
            action: "organization.updated",
            targetType: "organization",
            targetId: organizationId,
            metadata: { name: input.name },
            requestId,
        });

        return row;
    });

    return toOrganizationDto(updated, role);
}

export async function listMembers(userId: string, organizationId: string) {
    const role = await getOrganizationRole(userId, organizationId);
    if (!role) {
        throw ApiError.notFound("ORGANIZATION_NOT_FOUND", "组织不存在");
    }
    const rows = await listOrganizationAccess(getDb(), organizationId);
    return rows.map((member) =>
        toMemberDto(
            role === "owner" || member.userId === userId ? member : { ...member, email: "" },
        ),
    );
}

export async function updateMember(
    userId: string,
    organizationId: string,
    targetUserId: string,
    input: UpdateMemberInput,
    requestId: string | null,
) {
    const db = getDb();
    await requireOrganizationRole(userId, organizationId, "owner", db);

    const [target] = await db
        .select({ id: user.id, name: user.name, email: user.email })
        .from(user)
        .where(eq(user.id, targetUserId))
        .limit(1);

    if (!target) {
        throw ApiError.notFound("USER_NOT_FOUND", "成员不存在");
    }

    await db.transaction(async (tx) => {
        await requireLockedOrganizationRole(tx, userId, organizationId, "owner", "update");

        const explicit = await getExplicitMembership(tx, organizationId, targetUserId);
        const grants = await getRoleGrants(tx, organizationId, targetUserId);
        if (!explicit && grants.length === 0) {
            throw ApiError.notFound("USER_NOT_FOUND", "成员不属于当前组织");
        }

        const currentRole = explicit?.disabledAt
            ? null
            : highestRole([explicit?.role, ...grants.map((grant) => grant.role)]);

        const computedDisabledAt =
            input.disabled === undefined
                ? (explicit?.disabledAt ?? null)
                : input.disabled
                  ? (explicit?.disabledAt ?? new Date())
                  : null;

        const nextExplicitRole = input.role ?? explicit?.role ?? "viewer";
        const nextEffectiveRole = computedDisabledAt
            ? null
            : highestRole([nextExplicitRole, ...grants.map((grant) => grant.role)]);

        if (currentRole === "owner" && nextEffectiveRole !== "owner") {
            const ownerCount = await countEffectiveOwners(tx, organizationId);
            if (ownerCount <= 1) {
                throw ApiError.conflict("LAST_OWNER", "不能移除组织中最后一个 Owner");
            }
        }

        if (explicit) {
            await tx
                .update(organizationMembers)
                .set({
                    role: nextExplicitRole,
                    disabledAt: computedDisabledAt,
                    updatedAt: new Date(),
                })
                .where(
                    and(
                        eq(organizationMembers.organizationId, organizationId),
                        eq(organizationMembers.userId, targetUserId),
                    ),
                );
        } else {
            await tx.insert(organizationMembers).values({
                organizationId,
                userId: targetUserId,
                role: nextExplicitRole,
                disabledAt: computedDisabledAt,
            });
        }

        await recordAudit(tx, {
            organizationId,
            actorUserId: userId,
            action: "organization.member_updated",
            targetType: "user",
            targetId: targetUserId,
            metadata: {
                previousRole: currentRole,
                nextRole: nextEffectiveRole,
                disabled: computedDisabledAt !== null,
            },
            requestId,
        });

        await bumpOrganizationPolicy(tx, organizationId);
        await bumpMemberAccess(tx, organizationId, targetUserId, nextEffectiveRole);
        if (computedDisabledAt) {
            await revokeOrphanSessions(tx, [targetUserId]);
        }
    });

    notifyAccessChange(targetUserId, organizationId);

    const members = await listOrganizationAccess(db, organizationId);
    const member = members.find((item) => item.userId === targetUserId);
    if (!member) {
        throw ApiError.notFound("USER_NOT_FOUND", "成员不存在");
    }

    return toMemberDto(member);
}

function toAccessRuleDto(rule: typeof accessRules.$inferSelect) {
    return {
        id: rule.id,
        kind: rule.kind,
        githubUserId: rule.githubUserId,
        githubOrgSlug: rule.githubOrgSlug,
        githubTeamSlug: rule.githubTeamSlug,
        role: rule.role as OrgRole,
        enabled: rule.enabled,
        createdAt: rule.createdAt.toISOString(),
    };
}

export async function listAccessRules(userId: string, organizationId: string) {
    await requireOrganizationRole(userId, organizationId, "viewer");
    const rows = await getDb()
        .select()
        .from(accessRules)
        .where(eq(accessRules.organizationId, organizationId))
        .orderBy(accessRules.createdAt);
    return rows.map(toAccessRuleDto);
}

export async function createAccessRule(
    userId: string,
    organizationId: string,
    input: CreateAccessRuleInput,
    requestId: string | null,
) {
    const db = getDb();
    await requireOrganizationRole(userId, organizationId, "owner", db);

    const githubUserId = input.kind === "github_user" ? input.githubUserId?.trim() : null;
    const githubOrgSlug =
        input.kind === "github_user" ? null : input.githubOrgSlug?.trim().toLowerCase();
    const githubTeamSlug =
        input.kind === "github_team" ? input.githubTeamSlug?.trim().toLowerCase() : null;

    const rule = await db.transaction(async (tx) => {
        await requireLockedOrganizationRole(tx, userId, organizationId, "owner", "update");
        await bumpOrganizationPolicy(tx, organizationId);
        const [created] = await tx
            .insert(accessRules)
            .values({
                organizationId,
                kind: input.kind,
                githubUserId: githubUserId ?? null,
                githubOrgSlug: githubOrgSlug ?? null,
                githubTeamSlug: githubTeamSlug ?? null,
                role: input.role,
                enabled: true,
            })
            .returning();

        if (!created) {
            throw new Error("Failed to create access rule");
        }

        await recordAudit(tx, {
            organizationId,
            actorUserId: userId,
            action: "organization.access_rule_created",
            targetType: "access_rule",
            targetId: created.id,
            metadata: {
                kind: input.kind,
                role: input.role,
                githubUserId: githubUserId ?? null,
                githubOrgSlug: githubOrgSlug ?? null,
                githubTeamSlug: githubTeamSlug ?? null,
            },
            requestId,
        });

        return created;
    });

    return toAccessRuleDto(rule);
}

export async function deleteAccessRule(
    userId: string,
    organizationId: string,
    ruleId: string,
    requestId: string | null,
) {
    const db = getDb();
    await requireOrganizationRole(userId, organizationId, "owner", db);

    await db.transaction(async (tx) => {
        await requireLockedOrganizationRole(tx, userId, organizationId, "owner", "update");

        const grantRows = await tx
            .select({ userId: organizationRoleGrants.userId })
            .from(organizationRoleGrants)
            .where(
                and(
                    eq(organizationRoleGrants.organizationId, organizationId),
                    eq(organizationRoleGrants.ruleId, ruleId),
                ),
            );

        const [deleted] = await tx
            .delete(accessRules)
            .where(and(eq(accessRules.id, ruleId), eq(accessRules.organizationId, organizationId)))
            .returning({ id: accessRules.id, kind: accessRules.kind });

        if (!deleted) {
            throw ApiError.notFound("ACCESS_RULE_NOT_FOUND", "登录规则不存在");
        }

        // Deletion cascades to organization_role_grants; ensure at least one owner remains.
        if ((await countEffectiveOwners(tx, organizationId)) <= 0) {
            throw ApiError.conflict("LAST_OWNER", "不能删除会导致组织没有 Owner 的登录规则");
        }

        await recordAudit(tx, {
            organizationId,
            actorUserId: userId,
            action: "organization.access_rule_deleted",
            targetType: "access_rule",
            targetId: deleted.id,
            metadata: { kind: deleted.kind },
            requestId,
        });

        await bumpOrganizationPolicy(tx, organizationId);
        const affected = grantRows.map(({ userId }) => userId);
        await bumpRemovedGrants(tx, organizationId, affected);
        await revokeOrphanSessions(tx, affected);
    });
    notifyRuleRemoved(organizationId);
}

export async function addMember(
    userId: string,
    organizationId: string,
    input: CreateMemberInput,
    requestId: string | null,
) {
    const db = getDb();
    await requireOrganizationRole(userId, organizationId, "owner", db);

    const [target] = await db
        .select({ id: user.id, name: user.name, email: user.email })
        .from(account)
        .innerJoin(user, eq(account.userId, user.id))
        .where(and(eq(account.providerId, "github"), eq(account.accountId, input.githubId)))
        .limit(1);

    if (!target) {
        throw ApiError.notFound(
            "GITHUB_ACCOUNT_NOT_FOUND",
            "该 GitHub 账号尚未登录过，请让该账号先登录一次",
        );
    }

    await db.transaction(async (tx) => {
        await requireLockedOrganizationRole(tx, userId, organizationId, "owner", "update");

        const explicit = await getExplicitMembership(tx, organizationId, target.id);
        const grants = await getRoleGrants(tx, organizationId, target.id);
        const currentRole = explicit?.disabledAt
            ? null
            : highestRole([explicit?.role, ...grants.map((grant) => grant.role)]);
        const nextEffectiveRole = highestRole([input.role, ...grants.map((grant) => grant.role)]);
        if (currentRole === "owner" && nextEffectiveRole !== "owner") {
            const ownerCount = await countEffectiveOwners(tx, organizationId);
            if (ownerCount <= 1) {
                throw ApiError.conflict("LAST_OWNER", "不能移除组织中最后一个 Owner");
            }
        }

        await tx
            .insert(organizationMembers)
            .values({
                organizationId,
                userId: target.id,
                role: input.role,
            })
            .onConflictDoUpdate({
                target: [organizationMembers.organizationId, organizationMembers.userId],
                set: {
                    role: input.role,
                    disabledAt: null,
                    updatedAt: new Date(),
                },
            });

        await recordAudit(tx, {
            organizationId,
            actorUserId: userId,
            action: "organization.member_added",
            targetType: "user",
            targetId: target.id,
            metadata: {
                githubId: input.githubId,
                role: input.role,
                previousRole: currentRole,
                nextRole: nextEffectiveRole,
            },
            requestId,
        });
        await bumpOrganizationPolicy(tx, organizationId);
        await bumpMemberAccess(tx, organizationId, target.id, nextEffectiveRole);
    });
    notifyAccessChange(target.id, organizationId);

    const members = await listOrganizationAccess(db, organizationId);
    const member = members.find((item) => item.userId === target.id);
    if (!member) {
        throw ApiError.notFound("USER_NOT_FOUND", "成员不存在");
    }

    return toMemberDto(member);
}
