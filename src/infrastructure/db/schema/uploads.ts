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
import { uploadPurposeValues, uploadSessionStateValues } from "./enums";
import { projects } from "./projects";
import { artifacts, deltaPatches } from "./releases";
import { repoPackages } from "./repositories";

const timestampColumn = (name: string) => timestamp(name, { withTimezone: true });

export const uploadPurpose = pgEnum("upload_purpose", uploadPurposeValues);
export const uploadSessionState = pgEnum(
    "upload_session_state",
    uploadSessionStateValues,
);

const activeStates = sql`state
IN ('created', 'uploading', 'completing')`;

export const uploadSessions = pgTable(
    "upload_sessions",
    {
        id: uuid("id").defaultRandom().primaryKey(),
        organizationId: uuid("organization_id").notNull(),
        projectId: uuid("project_id").notNull(),
        purpose: uploadPurpose("purpose").notNull(),
        artifactId: uuid("artifact_id").references(() => artifacts.id, {
            onDelete: "cascade",
        }),
        patchId: uuid("patch_id").references(() => deltaPatches.id, {
            onDelete: "cascade",
        }),
        repoPackageId: uuid("repo_package_id").references(() => repoPackages.id, {
            onDelete: "cascade",
        }),
        fileName: text("file_name").notNull(),
        contentType: text("content_type").default("application/octet-stream").notNull(),
        declaredSize: bigint("declared_size", { mode: "number" }).notNull(),
        declaredSha256: text("declared_sha256").notNull(),
        stagingBucket: text("staging_bucket").notNull(),
        stagingKey: text("staging_key").notNull(),
        multipartUploadId: text("multipart_upload_id"),
        partSize: integer("part_size").notNull(),
        partCount: integer("part_count").notNull(),
        state: uploadSessionState("state").default("created").notNull(),
        expiresAt: timestampColumn("expires_at").notNull(),
        completedAt: timestampColumn("completed_at"),
        abortedAt: timestampColumn("aborted_at"),
        errorCode: text("error_code"),
        createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
        createdAt: timestampColumn("created_at").defaultNow().notNull(),
        updatedAt: timestampColumn("updated_at")
            .defaultNow()
            .$onUpdate(() => new Date())
            .notNull(),
    },
    (table) => [
        uniqueIndex("upload_sessions_artifact_active_idx")
            .on(table.artifactId)
            .where(activeStates),
        uniqueIndex("upload_sessions_patch_active_idx")
            .on(table.patchId)
            .where(activeStates),
        uniqueIndex("upload_sessions_repo_package_active_idx")
            .on(table.repoPackageId)
            .where(activeStates),
        index("upload_sessions_project_state_idx").on(
            table.projectId,
            table.state,
            table.expiresAt,
        ),
        index("upload_sessions_state_expires_idx").on(table.state, table.expiresAt),
        foreignKey({
            columns: [table.organizationId, table.projectId],
            foreignColumns: [projects.organizationId, projects.id],
            name: "upload_sessions_project_fk",
        }).onDelete("cascade"),
        check(
            "upload_sessions_one_target",
            sql`num_nonnulls
            (
            ${table.artifactId},
            ${table.patchId},
            ${table.repoPackageId}
            )
            =
            1`,
        ),
        check(
            "upload_sessions_purpose_matches_target",
            sql`(${table.purpose} = 'artifact' AND ${table.artifactId} IS NOT NULL)
                OR (
                ${table.purpose}
                =
                'patch'
                AND
                ${table.patchId}
                IS
                NOT
                NULL
                )
                OR
                (
                ${table.purpose}
                =
                'repo_package'
                AND
                ${table.repoPackageId}
                IS
                NOT
                NULL
                )`,
        ),
        check(
            "upload_sessions_declared_sha256_format",
            sql`${table.declaredSha256}
            ~ '^[0-9a-f]{64}$'`,
        ),
        check(
            "upload_sessions_size_range",
            sql`${table.declaredSize}
            > 0 AND
            ${table.declaredSize}
            <=
            2147483648`,
        ),
        check(
            "upload_sessions_part_range",
            sql`${table.partSize}
            >= 5242880 AND
            ${table.partCount}
            >
            0
            AND
            ${table.partCount}
            <=
            64`,
        ),
    ],
);

export type UploadSession = typeof uploadSessions.$inferSelect;
