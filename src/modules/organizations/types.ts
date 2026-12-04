import type { AccessRuleKind } from "@/infrastructure/db/schema/enums";
import type { OrgRole } from "@/modules/access/roles";

export type UpdateOrganizationInput = {
    name: string;
};

export type UpdateMemberInput = {
    role?: OrgRole;
    disabled?: boolean;
};

export type CreateMemberInput = {
    githubId: string;
    role: import("@/modules/access/roles").OrgRole;
};

export type CreateAccessRuleInput = {
    kind: AccessRuleKind;
    githubUserId?: string;
    githubOrgSlug?: string;
    githubTeamSlug?: string;
    role: import("@/modules/access/roles").OrgRole;
};
