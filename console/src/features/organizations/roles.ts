import type { Schema } from "../../api/contract";

export type OrgRole = Schema["ResultRole"];
export const orgRoleValues = [
    "viewer",
    "editor",
    "maintainer",
    "owner",
] as const satisfies readonly OrgRole[];

export const ORG_ROLE_LABELS: Record<OrgRole, string> = {
    viewer: "查看者",
    editor: "编辑者",
    maintainer: "维护者",
    owner: "所有者",
};

export const ORG_ROLE_DESCRIPTIONS: Record<OrgRole, string> = {
    viewer: "仅可浏览项目、版本、公告与运行状态，不能执行修改操作。",
    editor: "可编辑公告草稿，不能发布版本或修改组织设置。",
    maintainer: "可编辑版本草稿、在已获授权的设备上发布版本，并管理镜像、频道和大厅服务。",
    owner: "拥有组织与项目的全部权限，包括成员、登录规则与签名密钥管理。",
};

const rank: Record<OrgRole, number> = {
    viewer: 1,
    editor: 2,
    maintainer: 3,
    owner: 4,
};

export function isOrgRole(value: string): value is OrgRole {
    return (orgRoleValues as readonly string[]).includes(value);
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
