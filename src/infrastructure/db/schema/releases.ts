import { sql } from "drizzle-orm";
import {
    bigint,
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

import { user } from "./auth";
import { artifactFormatValues, releaseStateValues } from "./enums";
import { projects, projectTargets } from "./projects";

const timestampColumn = (name: string) => timestamp(name, { withTimezone: true });

export const releaseState = pgEnum("release_state", releaseStateValues);
export const artifactFormat = pgEnum("artifact_format", artifactFormatValues);

export const releases = pgTable(
    "releases",
    {
        id: uuid("id").defaultRandom().primaryKey(),
        organizationId: uuid("organization_id").notNull(),
        projectId: uuid("project_id").notNull(),
        version: text("version").notNull(),
        reserved: boolean("reserved").notNull().default(true),
        versionCode: integer("version_code").notNull(),
        versionCommit: text("version_commit"),
        notes: text("notes").default("").notNull(),
        state: releaseState("state").default("processing").notNull(),
        rowVersion: integer("row_version").default(1).notNull(),
        createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
        createdAt: timestampColumn("created_at").defaultNow().notNull(),
        updatedAt: timestampColumn("updated_at")
            .defaultNow()
            .$onUpdate(() => new Date())
            .notNull(),
    },
    (table) => [
        uniqueIndex("releases_project_version_idx").on(table.projectId, table.version)
            .where(sql`${table.versionCommit}
            is null and ${table.reserved}`),
        uniqueIndex("releases_project_version_code_idx").on(table.projectId, table.versionCode)
            .where(sql`${table.versionCommit}
            is null`),
        check(
            "releases_version_commit_format",
            sql`${table.versionCommit}
        ~ '^[a-f0-9]{40}$'`,
        ),
        index("releases_project_created_idx").on(table.projectId, table.createdAt, table.id),
        foreignKey({
            columns: [table.organizationId, table.projectId],
            foreignColumns: [projects.organizationId, projects.id],
            name: "releases_project_fk",
        }).onDelete("cascade"),
        check(
            "releases_version_format",
            sql`${table.version}
            ~ '^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$'`,
        ),
        check(
            "releases_version_code_range",
            sql`${table.versionCode}
            > 0 AND
            ${table.versionCode}
            <=
            2147483647`,
        ),
        check(
            "releases_row_version_positive",
            sql`${table.rowVersion}
        > 0`,
        ),
    ],
);

export const artifacts = pgTable(
    "artifacts",
    {
        id: uuid("id").defaultRandom().primaryKey(),
        organizationId: uuid("organization_id").notNull(),
        projectId: uuid("project_id").notNull(),
        releaseId: uuid("release_id")
            .notNull()
            .references(() => releases.id, { onDelete: "cascade" }),
        targetId: uuid("target_id")
            .notNull()
            .references(() => projectTargets.id, { onDelete: "no action" }),
        fileName: text("file_name").notNull(),
        objectKey: text("object_key").notNull(),
        sha256: text("sha256").notNull(),
        size: bigint("size", { mode: "number" }).notNull(),
        format: artifactFormat("format").notNull(),
        verifiedAt: timestampColumn("verified_at").defaultNow().notNull(),
        createdAt: timestampColumn("created_at").defaultNow().notNull(),
        updatedAt: timestampColumn("updated_at")
            .defaultNow()
            .$onUpdate(() => new Date())
            .notNull(),
    },
    (table) => [
        uniqueIndex("artifacts_release_target_idx").on(table.releaseId, table.targetId),
        index("artifacts_project_idx").on(table.projectId),
        foreignKey({
            columns: [table.organizationId, table.projectId],
            foreignColumns: [projects.organizationId, projects.id],
            name: "artifacts_project_fk",
        }).onDelete("cascade"),
        check("artifacts_sha256_format", sql`${table.sha256} ~ '^[0-9a-f]{64}$'`),
        check("artifacts_size_range", sql`${table.size} between 1 and 2147483648`),
    ],
);

export type Release = typeof releases.$inferSelect;
export type Artifact = typeof artifacts.$inferSelect;
