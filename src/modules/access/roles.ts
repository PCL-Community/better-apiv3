import { type OrgRole, orgRoleValues } from "@/infrastructure/db/schema/enums";

export { orgRoleValues };
export type { OrgRole };

export const ORG_ROLE_LABELS: Record<OrgRole, string> = {
    viewer: "查看者",
    editor: "编辑者",
    maintainer: "维护者",
    owner: "所有者",
};

const rank: Record<OrgRole, number> = {
    viewer: 1,
    editor: 2,
    maintainer: 3,
    owner: 4,
};

export function isOrgRole(value: string): value is OrgRole {
    return (
        orgRoleValues as readonly string[]
    ).includes(value);
}

export function roleRank(role: OrgRole): number {
    return rank[role];
}

export function highestRole(roles: Iterable<OrgRole | null | undefined>): OrgRole | null {
    let result: OrgRole | null = null;
    for (const role of roles) {
        if (!role) {
            continue;
        }
        if (result === null || roleRank(role) > roleRank(result)) {
            result = role;
        }
    }
    return result;
}

export function hasRequiredRole(actual: OrgRole, required: OrgRole): boolean {
    return roleRank(actual) >= roleRank(required);
}
