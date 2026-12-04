export const orgRoleValues = ["viewer", "editor", "maintainer", "owner"] as const;
export type OrgRole = (typeof orgRoleValues)[number];

export const accessRuleKindValues = ["github_user", "github_org", "github_team"] as const;
export type AccessRuleKind = (typeof accessRuleKindValues)[number];

export const platformValues = ["windows", "linux", "macos"] as const;
export type Platform = (typeof platformValues)[number];

export const archValues = ["x64", "arm64", "universal"] as const;
export type Arch = (typeof archValues)[number];

export const announcementStateValues = ["draft", "published", "archived"] as const;
export type AnnouncementState = (typeof announcementStateValues)[number];

export const mirrorKindValues = ["s3", "ftp", "http"] as const;
export type MirrorKind = (typeof mirrorKindValues)[number];
