import { sql } from "drizzle-orm";
import {
    type AnyPgColumn,
    boolean,
    check,
    foreignKey,
    index,
    integer,
    jsonb,
    pgEnum,
    pgTable,
    primaryKey,
    text,
    timestamp,
    unique,
    uniqueIndex,
    uuid,
} from "drizzle-orm/pg-core";

import { organizations } from "./app";
import { archValues, deliveryValues, platformValues, signatureSchemeValues } from "./enums";
import { deployments } from "./publishing";

const timestampColumn = (name: string) => timestamp(name, { withTimezone: true });

export const platform = pgEnum("platform", platformValues);
export const arch = pgEnum("arch", archValues);
export const delivery = pgEnum("delivery", deliveryValues);
export const signatureScheme = pgEnum("signature_scheme", signatureSchemeValues);

export const projects = pgTable(
    "projects",
    {
        id: uuid("id").defaultRandom().primaryKey(),
        organizationId: uuid("organization_id")
            .notNull()
            .references(() => organizations.id, { onDelete: "cascade" }),
        slug: text("slug").notNull(),
        name: text("name").notNull(),
        visibility: text("visibility").default("public").notNull(),
        defaultLocale: text("default_locale").default("zh-CN").notNull(),
        supportedLocales: text("supported_locales")
            .array()
            .default(sql`ARRAY
            ['zh-CN']::text[]`)
            .notNull(),
        features: jsonb("features").$type<Record<string, unknown>>().default({}).notNull(),
        createdAt: timestampColumn("created_at").defaultNow().notNull(),
        updatedAt: timestampColumn("updated_at")
            .defaultNow()
            .$onUpdate(() => new Date())
            .notNull(),
    },
    (table) => [
        uniqueIndex("projects_organization_slug_idx").on(table.organizationId, table.slug),
        unique("projects_organization_id_unique").on(table.organizationId, table.id),
        index("projects_organization_id_idx").on(table.organizationId),
        check("projects_slug_format", sql`${table.slug}
        ~ '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$'`),
        check("projects_visibility_public", sql`${table.visibility}
        = 'public'`),
        check(
            "projects_default_locale_supported",
            sql`${table.defaultLocale}
            = ANY(
            ${table.supportedLocales}
            )`,
        ),
        check("projects_supported_locales_not_empty", sql`cardinality
        (
        ${table.supportedLocales}
        )
        >
        0`),
    ],
);

export const projectTargets = pgTable(
    "project_targets",
    {
        id: uuid("id").defaultRandom().primaryKey(),
        organizationId: uuid("organization_id").notNull(),
        projectId: uuid("project_id").notNull(),
        platform: platform("platform").notNull(),
        arch: arch("arch").notNull(),
        packageFormat: text("package").notNull(),
        delivery: delivery("delivery").default("direct").notNull(),
        patchSupported: boolean("patch_supported").default(true).notNull(),
        label: text("label"),
        createdAt: timestampColumn("created_at").defaultNow().notNull(),
    },
    (table) => [
        uniqueIndex("project_targets_unique_idx").on(
            table.projectId,
            table.platform,
            table.arch,
            table.packageFormat,
            table.delivery,
        ),
        index("project_targets_project_idx").on(table.projectId),
        foreignKey({
            columns: [table.organizationId, table.projectId],
            foreignColumns: [projects.organizationId, projects.id],
            name: "project_targets_project_fk",
        }).onDelete("cascade"),
        check("project_targets_package_format", sql`${table.packageFormat}
        ~ '^[a-z0-9][a-z0-9-]{0,31}$'`),
    ],
);

export const channels = pgTable(
    "channels",
    {
        id: uuid("id").defaultRandom().primaryKey(),
        organizationId: uuid("organization_id").notNull(),
        projectId: uuid("project_id").notNull(),
        slug: text("slug").notNull(),
        name: text("name").notNull(),
        currentDeploymentId: uuid("current_deployment_id").references(
            (): AnyPgColumn => deployments.id,
            { onDelete: "set null" },
        ),
        revision: integer("revision").default(0).notNull(),
        signaturePolicy: text("signature_policy").default("manifest").notNull(),
        createdAt: timestampColumn("created_at").defaultNow().notNull(),
        updatedAt: timestampColumn("updated_at")
            .defaultNow()
            .$onUpdate(() => new Date())
            .notNull(),
    },
    (table) => [
        uniqueIndex("channels_project_slug_idx").on(table.projectId, table.slug),
        unique("channels_organization_id_unique").on(table.organizationId, table.id),
        index("channels_project_idx").on(table.projectId),
        foreignKey({
            columns: [table.organizationId, table.projectId],
            foreignColumns: [projects.organizationId, projects.id],
            name: "channels_project_fk",
        }).onDelete("cascade"),
        check("channels_slug_format", sql`${table.slug}
        ~ '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$'`),
        check("channels_revision_nonnegative", sql`${table.revision}
        >= 0`),
    ],
);

export const channelSignatureRequirements = pgTable(
    "channel_signature_requirements",
    {
        channelId: uuid("channel_id")
            .notNull()
            .references(() => channels.id, { onDelete: "cascade" }),
        scheme: signatureScheme("scheme").notNull(),
        required: boolean("required").default(true).notNull(),
        minKeyCount: integer("min_key_count").default(1).notNull(),
        createdAt: timestampColumn("created_at").defaultNow().notNull(),
    },
    (table) => [
        primaryKey({ columns: [table.channelId, table.scheme] }),
        check("channel_signature_requirements_min_keys", sql`${table.minKeyCount}
        > 0`),
    ],
);

export type Project = typeof projects.$inferSelect;
export type ProjectTarget = typeof projectTargets.$inferSelect;
export type Channel = typeof channels.$inferSelect;
export type ChannelSignatureRequirement = typeof channelSignatureRequirements.$inferSelect;
