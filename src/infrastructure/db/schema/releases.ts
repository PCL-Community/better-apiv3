import { sql } from "drizzle-orm";
import {
    bigint,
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
import { artifactFormatValues, artifactStateValues, releaseStateValues } from "./enums";
import { projects, projectTargets } from "./projects";

const timestampColumn = (name: string) => timestamp(name, { withTimezone: true });

export const releaseState = pgEnum("release_state", releaseStateValues);
export const artifactState = pgEnum("artifact_state", artifactStateValues);
export const artifactFormat = pgEnum("artifact_format", artifactFormatValues);

export const releases = pgTable(
    "releases",
    {
        id: uuid("id").defaultRandom().primaryKey(),
        organizationId: uuid("organization_id").notNull(),
        projectId: uuid("project_id").notNull(),
        version: text("version").notNull(),
        versionCode: integer("version_code").notNull(),
        notes: text("notes").default("").notNull(),
        state: releaseState("state").default("draft").notNull(),
        rowVersion: integer("row_version").default(1).notNull(),
        createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
        createdAt: timestampColumn("created_at").defaultNow().notNull(),
        updatedAt: timestampColumn("updated_at")
            .defaultNow()
            .$onUpdate(() => new Date())
            .notNull(),
    },
    (table) => [
        uniqueIndex("releases_project_version_idx").on(table.projectId, table.version),
        uniqueIndex("releases_project_version_code_idx").on(
            table.projectId,
            table.versionCode,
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
        check("releases_row_version_positive", sql`${table.rowVersion}
        > 0`),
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
        stagingKey: text("staging_key"),
        objectKey: text("object_key"),
        declaredSha256: text("declared_sha256").notNull(),
        verifiedSha256: text("verified_sha256"),
        declaredSize: bigint("declared_size", { mode: "number" }).notNull(),
        verifiedSize: bigint("verified_size", { mode: "number" }),
        format: artifactFormat("format").notNull(),
        state: artifactState("state").default("pending_upload").notNull(),
        errorCode: text("error_code"),
        createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
        verifiedAt: timestampColumn("verified_at"),
        createdAt: timestampColumn("created_at").defaultNow().notNull(),
        updatedAt: timestampColumn("updated_at")
            .defaultNow()
            .$onUpdate(() => new Date())
            .notNull(),
    },
    (table) => [
        uniqueIndex("artifacts_release_target_idx").on(table.releaseId, table.targetId),
        index("artifacts_project_state_idx").on(table.projectId, table.state),
        foreignKey({
            columns: [table.organizationId, table.projectId],
            foreignColumns: [projects.organizationId, projects.id],
            name: "artifacts_project_fk",
        }).onDelete("cascade"),
        check(
            "artifacts_declared_sha256_format",
            sql`${table.declaredSha256}
            ~ '^[0-9a-f]{64}$'`,
        ),
        check(
            "artifacts_verified_sha256_format",
            sql`${table.verifiedSha256}
            IS NULL OR
            ${table.verifiedSha256}
            ~
            '^[0-9a-f]{64}$'`,
        ),
        check(
            "artifacts_declared_size_range",
            sql`${table.declaredSize}
            > 0 AND
            ${table.declaredSize}
            <=
            2147483648`,
        ),
        check(
            "artifacts_verified_size_range",
            sql`${table.verifiedSize}
            IS NULL OR (
            ${table.verifiedSize}
            >
            0
            AND
            ${table.verifiedSize}
            <=
            2147483648
            )`,
        ),
    ],
);

export const deltaPatches = pgTable(
    "delta_patches",
    {
        id: uuid("id").defaultRandom().primaryKey(),
        organizationId: uuid("organization_id").notNull(),
        projectId: uuid("project_id").notNull(),
        baseArtifactId: uuid("base_artifact_id")
            .notNull()
            .references(() => artifacts.id, { onDelete: "cascade" }),
        targetArtifactId: uuid("target_artifact_id")
            .notNull()
            .references(() => artifacts.id, { onDelete: "cascade" }),
        algorithm: text("algorithm").default("bsdiff").notNull(),
        formatVersion: text("format_version").default("BSDIFF40").notNull(),
        fileName: text("file_name").notNull(),
        stagingKey: text("staging_key"),
        objectKey: text("object_key"),
        declaredSha256: text("declared_sha256").notNull(),
        verifiedSha256: text("verified_sha256"),
        size: bigint("size", { mode: "number" }).notNull(),
        source: text("source").default("upload").notNull(),
        state: artifactState("state").default("pending_upload").notNull(),
        errorCode: text("error_code"),
        createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
        verifiedAt: timestampColumn("verified_at"),
        createdAt: timestampColumn("created_at").defaultNow().notNull(),
        updatedAt: timestampColumn("updated_at")
            .defaultNow()
            .$onUpdate(() => new Date())
            .notNull(),
    },
    (table) => [
        uniqueIndex("delta_patches_pair_idx").on(
            table.baseArtifactId,
            table.targetArtifactId,
            table.algorithm,
            table.formatVersion,
        ),
        index("delta_patches_project_state_idx").on(table.projectId, table.state),
        index("delta_patches_target_idx").on(table.targetArtifactId),
        foreignKey({
            columns: [table.organizationId, table.projectId],
            foreignColumns: [projects.organizationId, projects.id],
            name: "delta_patches_project_fk",
        }).onDelete("cascade"),
        check("delta_patches_algorithm", sql`${table.algorithm}
        = 'bsdiff'`),
        check("delta_patches_format", sql`${table.formatVersion}
        = 'BSDIFF40'`),
        check(
            "delta_patches_file_name_format",
            sql`${table.fileName}
            ~ '^[0-9a-f]{64}_[0-9a-f]{64}\\.patch$'`,
        ),
        check(
            "delta_patches_declared_sha256_format",
            sql`${table.declaredSha256}
            ~ '^[0-9a-f]{64}$'`,
        ),
        check(
            "delta_patches_verified_sha256_format",
            sql`${table.verifiedSha256}
            IS NULL OR
            ${table.verifiedSha256}
            ~
            '^[0-9a-f]{64}$'`,
        ),
        check(
            "delta_patches_size_range",
            sql`(${table.size} > 0 AND ${table.size} <= 268435456)
                OR (
                ${table.state}
                IN
                (
                'skipped'
                ,
                'rejected'
                )
                AND
                ${table.size}
                =
                0
                )`,
        ),
    ],
);

export type Release = typeof releases.$inferSelect;
export type Artifact = typeof artifacts.$inferSelect;
export type DeltaPatch = typeof deltaPatches.$inferSelect;
