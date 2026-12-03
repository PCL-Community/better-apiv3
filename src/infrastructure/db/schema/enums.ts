export const orgRoleValues = ["viewer", "editor", "maintainer", "owner"] as const;
export type OrgRole = (typeof orgRoleValues)[number];

export const accessRuleKindValues = ["github_user", "github_org", "github_team"] as const;
export type AccessRuleKind = (typeof accessRuleKindValues)[number];
