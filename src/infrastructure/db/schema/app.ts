import { sql } from "drizzle-orm";
import {
    boolean,
    check,
    index,
    integer,
    jsonb,
    pgEnum,
    pgTable,
    primaryKey,
    text,
    timestamp,
    uniqueIndex,
    uuid,
} from "drizzle-orm/pg-core";

import { user } from "./auth";
import { accessRuleKindValues, orgRoleValues } from "./enums";

const timestampColumn = (name: string) => timestamp(name, { withTimezone: true });

export const orgRole = pgEnum("org_role", orgRoleValues);
export const accessRuleKind = pgEnum("access_rule_kind", accessRuleKindValues);

export const organizations = pgTable(
    "organizations",
    {
        id: uuid("id").defaultRandom().primaryKey(),
        slug: text("slug").notNull(),
        name: text("name").notNull(),
        policyVersion: integer("policy_version").default(1).notNull(),
        createdAt: timestampColumn("created_at").defaultNow().notNull(),
        updatedAt: timestampColumn("updated_at")
            .defaultNow()
            .$onUpdate(() => new Date())
            .notNull(),
    },
    (table) => [
        uniqueIndex("organizations_slug_idx").on(table.slug),
        check(
            "organizations_slug_format",
            sql`${table.slug}
            ~ '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$'`,
        ),
    ],
);

export const organizationMembers = pgTable(
    "organization_members",
    {
        organizationId: uuid("organization_id")
            .notNull()
            .references(() => organizations.id, { onDelete: "cascade" }),
        userId: text("user_id")
            .notNull()
            .references(() => user.id, { onDelete: "cascade" }),
        role: orgRole("role").default("viewer").notNull(),
        disabledAt: timestampColumn("disabled_at"),
        createdAt: timestampColumn("created_at").defaultNow().notNull(),
        updatedAt: timestampColumn("updated_at")
            .defaultNow()
            .$onUpdate(() => new Date())
            .notNull(),
    },
    (table) => [
        primaryKey({ columns: [table.organizationId, table.userId] }),
        index("organization_members_user_id_idx").on(table.userId),
    ],
);

export const organizationAccessVersions = pgTable(
    "organization_access_versions",
    {
        organizationId: uuid("organization_id")
            .notNull()
            .references(() => organizations.id, { onDelete: "cascade" }),
        userId: text("user_id")
            .notNull()
            .references(() => user.id, { onDelete: "cascade" }),
        version: integer("version").default(1).notNull(),
        publishRevokedAtVersion: integer("publish_revoked_at_version").default(0).notNull(),
    },
    (table) => [primaryKey({ columns: [table.organizationId, table.userId] })],
);

export const accessRules = pgTable(
    "access_rules",
    {
        id: uuid("id").defaultRandom().primaryKey(),
        organizationId: uuid("organization_id").references(() => organizations.id, {
            onDelete: "cascade",
        }),
        kind: accessRuleKind("kind").notNull(),
        githubOrgId: text("github_org_id"),
        githubOrgSlug: text("github_org_slug"),
        githubTeamId: text("github_team_id"),
        githubTeamSlug: text("github_team_slug"),
        githubUserId: text("github_user_id"),
        role: orgRole("role"),
        enabled: boolean("enabled").default(true).notNull(),
        createdAt: timestampColumn("created_at").defaultNow().notNull(),
        updatedAt: timestampColumn("updated_at")
            .defaultNow()
            .$onUpdate(() => new Date())
            .notNull(),
    },
    (table) => [
        index("access_rules_enabled_idx").on(table.enabled),
        index("access_rules_organization_id_idx").on(table.organizationId),
        check(
            "access_rules_target_shape",
            sql`
                (
                    ${table.kind} = 'github_user'
                    AND ${table.githubUserId} IS NOT NULL)
                OR (
                ${table.kind}
                =
                'github_org'
                AND
                ${table.githubOrgSlug}
                IS
                NOT
                NULL
                )
                OR
                (
                ${table.kind}
                =
                'github_team'
                AND
                ${table.githubOrgSlug}
                IS
                NOT
                NULL
                AND
                ${table.githubTeamSlug}
                IS
                NOT
                NULL
                )
            `,
        ),
        check(
            "access_rules_role_required_for_organization",
            sql`
                ${table.organizationId}
                IS NULL
            OR
                ${table.role}
                IS
                NOT
                NULL`,
        ),
    ],
);

export const organizationRoleGrants = pgTable(
    "organization_role_grants",
    {
        organizationId: uuid("organization_id")
            .notNull()
            .references(() => organizations.id, { onDelete: "cascade" }),
        userId: text("user_id")
            .notNull()
            .references(() => user.id, { onDelete: "cascade" }),
        ruleId: uuid("rule_id")
            .notNull()
            .references(() => accessRules.id, { onDelete: "cascade" }),
        role: orgRole("role").notNull(),
        verifiedAt: timestampColumn("verified_at").defaultNow().notNull(),
    },
    (table) => [
        primaryKey({ columns: [table.organizationId, table.userId, table.ruleId] }),
        index("organization_role_grants_user_id_idx").on(table.userId),
    ],
);

export const auditLogs = pgTable(
    "audit_logs",
    {
        id: uuid("id").defaultRandom().primaryKey(),
        organizationId: uuid("organization_id").references(() => organizations.id, {
            onDelete: "set null",
        }),
        actorUserId: text("actor_user_id").references(() => user.id, {
            onDelete: "set null",
        }),
        action: text("action").notNull(),
        targetType: text("target_type"),
        targetId: text("target_id"),
        metadata: jsonb("metadata").$type<Record<string, unknown>>().default({}).notNull(),
        requestId: text("request_id"),
        createdAt: timestampColumn("created_at").defaultNow().notNull(),
    },
    (table) => [
        index("audit_logs_organization_created_idx").on(
            table.organizationId,
            table.createdAt,
            table.id,
        ),
        index("audit_logs_actor_created_idx").on(table.actorUserId, table.createdAt),
    ],
);
