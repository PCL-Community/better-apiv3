import { accessRuleKindValues } from "@/infrastructure/db/schema/enums";
import { orgRoleValues } from "@/modules/access/roles";
import { z } from "@hono/zod-openapi";

export const OrgRoleSchema = z.enum(orgRoleValues).openapi("OrgRole");
export const AccessRuleKindSchema = z.enum(accessRuleKindValues).openapi("AccessRuleKind");

export const OrganizationSchema = z
    .object({
        id: z.uuid(),
        slug: z.string(),
        name: z.string(),
        policyVersion: z.number().int(),
        createdAt: z.iso.datetime(),
        updatedAt: z.iso.datetime(),
    })
    .openapi("Organization");

export const OrganizationWithRoleSchema = OrganizationSchema.extend({
    role: OrgRoleSchema,
}).openapi("OrganizationWithRole");

export const OrganizationListSchema = z
    .object({
        items: z.array(OrganizationWithRoleSchema),
        nextCursor: z.string().nullable(),
    })
    .openapi("OrganizationList");

export const MemberSchema = z
    .object({
        userId: z.string(),
        name: z.string(),
        email: z.string(),
        image: z.string().nullable(),
        explicitRole: OrgRoleSchema.nullable(),
        grantRoles: z.array(OrgRoleSchema),
        effectiveRole: OrgRoleSchema.nullable(),
        disabledAt: z.iso.datetime().nullable(),
        createdAt: z.iso.datetime().nullable(),
        lastVerifiedAt: z.iso.datetime().nullable(),
    })
    .openapi("OrganizationMember");

export const MemberListSchema = z
    .object({
        items: z.array(MemberSchema),
        nextCursor: z.string().nullable(),
    })
    .openapi("OrganizationMemberList");

export const AccessRuleSchema = z
    .object({
        id: z.uuid(),
        kind: AccessRuleKindSchema,
        githubUserId: z.string().nullable(),
        githubOrgSlug: z.string().nullable(),
        githubTeamSlug: z.string().nullable(),
        role: OrgRoleSchema,
        enabled: z.boolean(),
        createdAt: z.iso.datetime(),
    })
    .openapi("AccessRule");

export const AccessRuleListSchema = z
    .object({
        items: z.array(AccessRuleSchema),
        nextCursor: z.string().nullable(),
    })
    .openapi("AccessRuleList");

export const UpdateOrganizationSchema = z
    .object({
        name: z.string().trim().min(1).max(100),
    })
    .openapi("UpdateOrganization");

export const UpdateMemberSchema = z
    .object({
        role: OrgRoleSchema.optional(),
        disabled: z.boolean().optional(),
    })
    .refine((value) => value.role !== undefined || value.disabled !== undefined, {
        message: "role 和 disabled 至少提供一个",
    })
    .openapi("UpdateOrganizationMember");

export const CreateMemberSchema = z
    .object({
        githubId: z.string().regex(/^\d+$/, "必须是 GitHub 数字 ID"),
        role: OrgRoleSchema,
    })
    .openapi("CreateOrganizationMember");

export const CreateAccessRuleSchema = z
    .object({
        kind: AccessRuleKindSchema,
        githubUserId: z.string().regex(/^\d+$/, "必须是 GitHub 数字 ID").optional(),
        githubOrgSlug: z.string().trim().min(1).max(100).optional(),
        githubTeamSlug: z.string().trim().min(1).max(100).optional(),
        role: OrgRoleSchema,
    })
    .refine(
        (value) => {
            if (value.kind === "github_user") {
                return Boolean(value.githubUserId);
            }
            if (value.kind === "github_org") {
                return Boolean(value.githubOrgSlug);
            }
            return Boolean(value.githubOrgSlug && value.githubTeamSlug);
        },
        { message: "规则目标与 kind 不匹配" },
    )
    .openapi("CreateAccessRule");

export const OrganizationParamsSchema = z.object({
    orgId: z.uuid(),
});

export const MemberParamsSchema = z.object({
    orgId: z.uuid(),
    userId: z.string().min(1),
});

export const AccessRuleParamsSchema = z.object({
    orgId: z.uuid(),
    ruleId: z.uuid(),
});

export type OrganizationDto = z.infer<typeof OrganizationWithRoleSchema>;
export type MemberDto = z.infer<typeof MemberSchema>;
export type AccessRuleDto = z.infer<typeof AccessRuleSchema>;
