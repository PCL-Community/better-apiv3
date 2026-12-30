import type { Database } from "@/infrastructure/db";
import {
    organizationAccessVersions as versions,
    organizationMembers as members,
    organizationRoleGrants as grants,
    session,
    organizations,
} from "@/infrastructure/db/schema";
import { eq, sql } from "drizzle-orm";

import { hasRequiredRole, type OrgRole } from "./roles";

export async function bumpOrganizationPolicy(tx: Pick<Database, "update">, organizationId: string) {
    await tx
        .update(organizations)
        .set({ policyVersion: sql`${organizations.policyVersion} + 1` })
        .where(eq(organizations.id, organizationId));
}

export async function bumpMemberAccess(
    tx: Pick<Database, "insert">,
    organizationId: string,
    userId: string,
    nextRole: OrgRole | null,
) {
    const revoked = !nextRole || !hasRequiredRole(nextRole, "maintainer");
    await tx
        .insert(versions)
        .values({ organizationId, userId, publishRevokedAtVersion: revoked ? 1 : 0 })
        .onConflictDoUpdate({
            target: [versions.organizationId, versions.userId],
            set: {
                version: sql`${versions.version} + 1`,
                publishRevokedAtVersion: revoked ? sql`${versions.version} + 1` : undefined,
            },
        });
}

export async function bumpRemovedGrants(
    tx: Pick<Database, "execute">,
    organizationId: string,
    userIds: string[],
) {
    if (!userIds.length) {
        return;
    }
    await tx.execute(sql`
        insert into ${versions} as existing (organization_id, user_id, publish_revoked_at_version)
        select ${organizationId}, affected.id, case
            when m.disabled_at is null and (m.role in ('owner','maintainer') or exists(
                select 1 from ${grants} as g
                where g.organization_id = ${organizationId} and g.user_id = affected.id
                    and g.role in ('owner','maintainer')
            )) then 0 else 1 end
        from unnest(${sql.param(userIds)}::text[]) as affected(id)
        left join ${members} as m on m.organization_id = ${organizationId} and m.user_id = affected.id
        on conflict (organization_id, user_id) do update
            set version = existing.version + 1,
                publish_revoked_at_version = case when excluded.publish_revoked_at_version = 1
                    then existing.version + 1 else existing.publish_revoked_at_version end
    `);
}

export async function revokeOrphanSessions(tx: Pick<Database, "execute">, userIds: string[]) {
    if (!userIds.length) {
        return;
    }
    await tx.execute(sql`
        delete from ${session} as s
        where s.user_id = any(${sql.param(userIds)}::text[])
            and not exists (select 1 from ${members} as m
                where m.user_id = s.user_id and m.disabled_at is null)
            and not exists (select 1 from ${grants} as g
                left join ${members} as m on m.organization_id = g.organization_id and m.user_id=g.user_id
                where g.user_id=s.user_id and m.disabled_at is null)
    `);
}
