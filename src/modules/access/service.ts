import { refreshOrganizationGrants } from "@/infrastructure/auth/eligibility";
import { type Database, getDb } from "@/infrastructure/db";
import {
    accessRules,
    organizationAccessVersions as versions,
    organizationMembers as members,
    organizationRoleGrants as grants,
    organizations,
    projects,
} from "@/infrastructure/db/schema";
import { ApiError } from "@/infrastructure/http/errors";
import { assertCurrentPolicy } from "@/modules/security/policy";
import { and, eq } from "drizzle-orm";
import { cache } from "react";

import { hasRequiredRole, highestRole, ORG_ROLE_LABELS, type OrgRole } from "./roles";

export { bumpOrganizationPolicy } from "./versions";

type Reader = Pick<Database, "select">;

async function readAccess(db: Reader, organizationId: string, userId: string) {
    const rows = await db
        .select({
            policyVersion: organizations.policyVersion,
            accessVersion: versions.version,
            publishRevokedAtVersion: versions.publishRevokedAtVersion,
            explicit: members.role,
            disabledAt: members.disabledAt,
            grant: grants.role,
            verifiedAt: grants.verifiedAt,
            kind: accessRules.kind,
        })
        .from(organizations)
        .leftJoin(
            members,
            and(eq(members.organizationId, organizations.id), eq(members.userId, userId)),
        )
        .leftJoin(
            versions,
            and(eq(versions.organizationId, organizations.id), eq(versions.userId, userId)),
        )
        .leftJoin(
            grants,
            and(eq(grants.organizationId, organizations.id), eq(grants.userId, userId)),
        )
        .leftJoin(
            accessRules,
            and(
                eq(accessRules.organizationId, organizations.id),
                eq(accessRules.id, grants.ruleId),
                eq(accessRules.role, grants.role),
                eq(accessRules.enabled, true),
            ),
        )
        .where(eq(organizations.id, organizationId));
    const first = rows[0];
    if (!first || first.disabledAt) {
        return null;
    }
    const now = Date.now();
    const roles = [first.explicit];
    const stale: OrgRole[] = [];
    for (const row of rows) {
        if (!row.kind || !row.grant || !row.verifiedAt) {
            continue;
        }
        const age = now - row.verifiedAt.getTime();
        if (row.kind === "github_user" || age < 300_000) {
            roles.push(row.grant);
        } else {
            stale.push(row.grant);
            if (age < 1_800_000) {
                roles.push("viewer");
            }
        }
    }
    return {
        role: highestRole(roles),
        stale: highestRole(stale),
        policyVersion: first.policyVersion,
        accessVersion: first.accessVersion ?? 0,
        publishRevokedAtVersion: first.publishRevokedAtVersion ?? 0,
    };
}

function checkAccess(access: Awaited<ReturnType<typeof readAccess>>, requiredRole: OrgRole) {
    if (!access?.role || !hasRequiredRole(access.role, requiredRole)) {
        if (access?.stale && hasRequiredRole(access.stale, requiredRole)) {
            throw ApiError.unavailable(
                "GRANT_REFRESH_REQUIRED",
                "需要重新验证 GitHub 组织权限，请重试",
            );
        }
        if (!access?.role) {
            throw ApiError.notFound("ORGANIZATION_NOT_FOUND", "组织不存在");
        }
        throw ApiError.forbidden(
            "INSUFFICIENT_ROLE",
            `需要 ${ORG_ROLE_LABELS[requiredRole]} 或更高权限`,
        );
    }
    return { ...access, role: access.role };
}

const readForRender = cache(async (db: Database, organizationId: string, userId: string) =>
    readAccess(db, organizationId, userId),
);

async function resolveAccess(
    db: Database,
    organizationId: string,
    userId: string,
    requiredRole: OrgRole,
) {
    const access = await (requiredRole === "viewer" ? readForRender : readAccess)(
        db,
        organizationId,
        userId,
    );
    if (!access?.stale || !hasRequiredRole(access.stale, requiredRole)) {
        return access;
    }
    if (access.role && hasRequiredRole(access.role, requiredRole)) {
        return access;
    }
    await refreshOrganizationGrants(
        db,
        organizationId,
        userId,
        access.policyVersion,
        access.accessVersion,
    );
    return readAccess(db, organizationId, userId);
}

export async function requireOrganizationRole(
    userId: string,
    organizationId: string,
    requiredRole: OrgRole,
    db: Database = getDb(),
) {
    return checkAccess(await resolveAccess(db, organizationId, userId, requiredRole), requiredRole);
}

export async function getOrganizationRole(
    userId: string,
    organizationId: string,
    db: Database = getDb(),
): Promise<OrgRole | null> {
    const access = await readForRender(db, organizationId, userId);
    if (access?.stale && (!access.role || !hasRequiredRole(access.role, access.stale))) {
        try {
            return (await resolveAccess(db, organizationId, userId, access.stale))?.role ?? null;
        } catch (error) {
            if (error instanceof ApiError && error.code === "GRANT_REFRESH_REQUIRED") {
                return access.role;
            }
            throw error;
        }
    }
    return access?.role ?? null;
}

export async function requireLockedOrganizationRole(
    tx: Reader,
    userId: string,
    organizationId: string,
    requiredRole: OrgRole,
    mode: "share" | "update" = "share",
) {
    await tx
        .select({ id: organizations.id })
        .from(organizations)
        .where(eq(organizations.id, organizationId))
        .for(mode);
    const access = checkAccess(await readAccess(tx, organizationId, userId), requiredRole);
    await assertCurrentPolicy(tx, organizationId);
    return { ...access, organizationId };
}

export async function requireLockedProjectRole(
    tx: Reader,
    userId: string,
    projectId: string,
    requiredRole: OrgRole,
    mode: "share" | "update" = "share",
) {
    const [project] = await tx
        .select({ organizationId: projects.organizationId })
        .from(projects)
        .where(eq(projects.id, projectId));
    if (!project) {
        throw ApiError.notFound("PROJECT_NOT_FOUND", "项目不存在");
    }
    return requireLockedOrganizationRole(tx, userId, project.organizationId, requiredRole, mode);
}
