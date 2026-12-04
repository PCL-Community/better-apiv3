import { sql } from "drizzle-orm";
import {
    boolean,
    check,
    foreignKey,
    index,
    integer,
    pgEnum,
    pgTable,
    text,
    timestamp,
    uniqueIndex,
    uuid,
} from "drizzle-orm/pg-core";

import { mirrorKindValues } from "./enums";
import { projects } from "./projects";

const timestampColumn = (name: string) => timestamp(name, { withTimezone: true });

export const mirrorKind = pgEnum("mirror_kind", mirrorKindValues);

export const storageMirrors = pgTable(
    "storage_mirrors",
    {
        id: uuid("id").defaultRandom().primaryKey(),
        organizationId: uuid("organization_id").notNull(),
        projectId: uuid("project_id").notNull(),
        name: text("name").notNull(),
        kind: mirrorKind("kind").notNull(),
        endpoint: text("endpoint"),
        publicBaseUrl: text("public_base_url").notNull(),
        groupName: text("group_name").notNull(),
        priority: integer("priority").default(100).notNull(),
        required: boolean("required").default(false).notNull(),
        enabled: boolean("enabled").default(true).notNull(),
        createdAt: timestampColumn("created_at").defaultNow().notNull(),
        updatedAt: timestampColumn("updated_at")
            .defaultNow()
            .$onUpdate(() => new Date())
            .notNull(),
    },
    (table) => [
        uniqueIndex("storage_mirrors_project_name_idx").on(table.projectId, table.name),
        index("storage_mirrors_project_idx").on(table.projectId),
        index("storage_mirrors_group_idx").on(table.projectId, table.groupName),
        foreignKey({
            columns: [table.organizationId, table.projectId],
            foreignColumns: [projects.organizationId, projects.id],
            name: "storage_mirrors_project_fk",
        }).onDelete("cascade"),
        check("storage_mirrors_https", sql`${table.publicBaseUrl}
        ~ '^https://'`),
        check(
            "storage_mirrors_ftp_endpoint",
            sql`${table.kind}
            <> 'ftp' OR (
            ${table.endpoint}
            IS
            NOT
            NULL
            AND
            (
            ${table.endpoint}
            ~
            '^ftps://'
            OR
            ${table.endpoint}
            ~
            '^sftp://'
            )
            )`,
        ),
        check("storage_mirrors_group_format", sql`${table.groupName}
        ~ '^[a-z0-9][a-z0-9-]{0,31}$'`),
        check("storage_mirrors_priority_nonnegative", sql`${table.priority}
        >= 0`),
    ],
);

export type StorageMirror = typeof storageMirrors.$inferSelect;
