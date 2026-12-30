import type { Database } from "@/infrastructure/db";
import {
    accessRules,
    organizationMembers,
    organizationRoleGrants,
    organizations,
    user,
} from "@/infrastructure/db/schema";
import { and, eq, isNotNull, isNull } from "drizzle-orm";

import { highestRole, type OrgRole, roleRank } from "./roles";

export type Organization = typeof organizations.$inferSelect;

export type AccessibleOrganization = {
    organization: Organization;
    role: OrgRole;
    refresh: boolean;
};

export type MemberAccess = {
    userId: string;
    name: string;
    email: string;
    image: string | null;
    explicitRole: OrgRole | null;
    grantRoles: OrgRole[];
    effectiveRole: OrgRole | null;
    disabledAt: Date | null;
    createdAt: Date | null;
    lastVerifiedAt: Date | null;
};

type SelectExecutor = Pick<Database, "select">;

export async function getExplicitMembership(
    db: SelectExecutor,
    organizationId: string,
    userId: string,
) {
    const [row] = await db
        .select()
        .from(organizationMembers)
        .where(
            and(
                eq(organizationMembers.organizationId, organizationId),
                eq(organizationMembers.userId, userId),
            ),
        )
        .limit(1);
    return row ?? null;
}

export async function getRoleGrants(db: SelectExecutor, organizationId: string, userId: string) {
    return db
        .select()
        .from(organizationRoleGrants)
        .where(
            and(
                eq(organizationRoleGrants.organizationId, organizationId),
                eq(organizationRoleGrants.userId, userId),
            ),
        );
}

export async function getEffectiveRole(
    db: SelectExecutor,
    organizationId: string,
    userId: string,
): Promise<OrgRole | null> {
    const explicit = await getExplicitMembership(db, organizationId, userId);
    if (explicit?.disabledAt) {
        return null;
    }

    const grants = await getRoleGrants(db, organizationId, userId);
    return highestRole([explicit?.role, ...grants.map((grant) => grant.role)]);
}

export async function listAccessibleOrganizations(
    db: Database,
    userId: string,
): Promise<AccessibleOrganization[]> {
    const explicitRows = await db
        .select({
            organization: organizations,
            role: organizationMembers.role,
        })
        .from(organizationMembers)
        .innerJoin(organizations, eq(organizationMembers.organizationId, organizations.id))
        .where(and(eq(organizationMembers.userId, userId), isNull(organizationMembers.disabledAt)));

    const disabledRows = await db
        .select({ organizationId: organizationMembers.organizationId })
        .from(organizationMembers)
        .where(
            and(eq(organizationMembers.userId, userId), isNotNull(organizationMembers.disabledAt)),
        );
    const disabledOrgIds = new Set(disabledRows.map((row) => row.organizationId));

    const grantRows = await db
        .select({
            organization: organizations,
            role: organizationRoleGrants.role,
            verifiedAt: organizationRoleGrants.verifiedAt,
            kind: accessRules.kind,
        })
        .from(organizationRoleGrants)
        .innerJoin(organizations, eq(organizationRoleGrants.organizationId, organizations.id))
        .innerJoin(
            accessRules,
            and(
                eq(organizationRoleGrants.ruleId, accessRules.id),
                eq(accessRules.organizationId, organizations.id),
                eq(organizationRoleGrants.role, accessRules.role),
                eq(accessRules.enabled, true),
            ),
        )
        .where(eq(organizationRoleGrants.userId, userId));

    const needsRefresh = new Set<string>();
    const merged = new Map<string, { organization: Organization; roles: OrgRole[] }>();

    for (const row of explicitRows) {
        const current = merged.get(row.organization.id) ?? {
            organization: row.organization,
            roles: [],
        };
        current.roles.push(row.role);
        merged.set(row.organization.id, current);
    }

    for (const row of grantRows) {
        if (row.kind !== "github_user" && Date.now() - row.verifiedAt.getTime() >= 300_000) {
            needsRefresh.add(row.organization.id);
        }
        if (disabledOrgIds.has(row.organization.id)) {
            continue;
        }
        const current = merged.get(row.organization.id) ?? {
            organization: row.organization,
            roles: [],
        };
        current.roles.push(row.role);
        merged.set(row.organization.id, current);
    }

    return [...merged.values()]
        .map((entry) => ({
            organization: entry.organization,
            refresh: needsRefresh.has(entry.organization.id),
            role: highestRole(entry.roles) as OrgRole,
        }))
        .sort((a, b) => a.organization.name.localeCompare(b.organization.name, "zh-CN"));
}

export async function listOrganizationAccess(
    db: Database,
    organizationId: string,
): Promise<MemberAccess[]> {
    const explicitRows = await db
        .select({
            userId: user.id,
            name: user.name,
            email: user.email,
            image: user.image,
            role: organizationMembers.role,
            disabledAt: organizationMembers.disabledAt,
            createdAt: organizationMembers.createdAt,
        })
        .from(organizationMembers)
        .innerJoin(user, eq(organizationMembers.userId, user.id))
        .where(eq(organizationMembers.organizationId, organizationId));

    const grantRows = await db
        .select({
            userId: user.id,
            name: user.name,
            email: user.email,
            image: user.image,
            role: organizationRoleGrants.role,
            verifiedAt: organizationRoleGrants.verifiedAt,
        })
        .from(organizationRoleGrants)
        .innerJoin(user, eq(organizationRoleGrants.userId, user.id))
        .where(eq(organizationRoleGrants.organizationId, organizationId));

    const merged = new Map<string, MemberAccess>();

    for (const row of explicitRows) {
        merged.set(row.userId, {
            userId: row.userId,
            name: row.name,
            email: row.email,
            image: row.image,
            explicitRole: row.role,
            grantRoles: [],
            effectiveRole: row.disabledAt ? null : row.role,
            disabledAt: row.disabledAt,
            createdAt: row.createdAt,
            lastVerifiedAt: null,
        });
    }

    for (const row of grantRows) {
        const current = merged.get(row.userId) ?? {
            userId: row.userId,
            name: row.name,
            email: row.email,
            image: row.image,
            explicitRole: null,
            grantRoles: [],
            effectiveRole: null,
            disabledAt: null,
            createdAt: null,
            lastVerifiedAt: null,
        };

        current.grantRoles.push(row.role);
        current.lastVerifiedAt =
            current.lastVerifiedAt === null || row.verifiedAt > current.lastVerifiedAt
                ? row.verifiedAt
                : current.lastVerifiedAt;
        current.effectiveRole = current.disabledAt
            ? null
            : highestRole([current.explicitRole, ...current.grantRoles]);
        merged.set(row.userId, current);
    }

    return [...merged.values()].sort((a, b) => {
        const rankA = a.effectiveRole ? roleRank(a.effectiveRole) : 0;
        const rankB = b.effectiveRole ? roleRank(b.effectiveRole) : 0;
        if (rankA !== rankB) {
            return rankB - rankA;
        }
        return a.name.localeCompare(b.name, "zh-CN");
    });
}

export async function countEffectiveOwners(
    db: SelectExecutor,
    organizationId: string,
): Promise<number> {
    const explicitRows = await db
        .select({ userId: organizationMembers.userId, disabledAt: organizationMembers.disabledAt })
        .from(organizationMembers)
        .where(
            and(
                eq(organizationMembers.organizationId, organizationId),
                eq(organizationMembers.role, "owner"),
            ),
        );

    const grantRows = await db
        .select({ userId: organizationRoleGrants.userId })
        .from(organizationRoleGrants)
        .where(
            and(
                eq(organizationRoleGrants.organizationId, organizationId),
                eq(organizationRoleGrants.role, "owner"),
            ),
        );

    const disabledRows = await db
        .select({ userId: organizationMembers.userId })
        .from(organizationMembers)
        .where(
            and(
                eq(organizationMembers.organizationId, organizationId),
                isNotNull(organizationMembers.disabledAt),
            ),
        );

    const disabled = new Set(disabledRows.map((row) => row.userId));
    const owners = new Set<string>();

    for (const row of explicitRows) {
        if (!row.disabledAt && !disabled.has(row.userId)) {
            owners.add(row.userId);
        }
    }
    for (const row of grantRows) {
        if (!disabled.has(row.userId)) {
            owners.add(row.userId);
        }
    }

    return owners.size;
}
