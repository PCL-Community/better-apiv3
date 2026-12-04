import { type Database, getDb } from "@/infrastructure/db";
import { organizations } from "@/infrastructure/db/schema";
import { ApiError } from "@/infrastructure/http/errors";
import { eq } from "drizzle-orm";

import { getEffectiveRole } from "./queries";
import { hasRequiredRole, ORG_ROLE_LABELS, type OrgRole } from "./roles";

export async function requireOrganizationRole(
    userId: string,
    organizationId: string,
    requiredRole: OrgRole,
    db: Database = getDb(),
): Promise<{ role: OrgRole }> {
    const [organization] = await db
        .select({ id: organizations.id })
        .from(organizations)
        .where(eq(organizations.id, organizationId))
        .limit(1);

    if (!organization) {
        throw ApiError.notFound("ORGANIZATION_NOT_FOUND", "组织不存在");
    }

    const role = await getEffectiveRole(db, organizationId, userId);
    if (!role) {
        throw ApiError.notFound("ORGANIZATION_NOT_FOUND", "组织不存在");
    }

    if (!hasRequiredRole(role, requiredRole)) {
        throw ApiError.forbidden(
            "INSUFFICIENT_ROLE",
            `需要 ${ORG_ROLE_LABELS[requiredRole]} 或更高权限`,
        );
    }

    return { role };
}

export async function getOrganizationRole(
    userId: string,
    organizationId: string,
    db: Database = getDb(),
): Promise<OrgRole | null> {
    return getEffectiveRole(db, organizationId, userId);
}
