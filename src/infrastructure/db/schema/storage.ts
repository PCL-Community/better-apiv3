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
    primaryKey,
    text,
    timestamp,
    uniqueIndex,
    uuid,
} from "drizzle-orm/pg-core";

import { mirrorKindValues, mirrorStateValues } from "./enums";
import { projects } from "./projects";

const timestampColumn = (name: string) => timestamp(name, { withTimezone: true });

export const automationPendingObjects = pgTable(
    "automation_pending_objects",
    {
        id: uuid("id").defaultRandom().primaryKey(),
        projectId: uuid("project_id")
            .notNull()
            .references(() => projects.id, { onDelete: "cascade" }),
        objectKey: text("object_key").notNull(),
        size: bigint("size", { mode: "number" }).notNull(),
        checkAt: timestampColumn("check_at").defaultNow().notNull(),
    },
    (table) => [
        index("automation_pending_objects_check_idx").on(table.checkAt),
        index("automation_pending_objects_project_key_idx").on(table.projectId, table.objectKey),
        check("automation_pending_objects_positive_size", sql`${table.size} > 0`),
    ],
);

export const mirrorKind = pgEnum("mirror_kind", mirrorKindValues);
export const objectMirrorState = pgEnum("object_mirror_state", mirrorStateValues);

export const storageMirrors = pgTable(
    "storage_mirrors",
    {
        id: uuid("id").defaultRandom().primaryKey(),
        organizationId: uuid("organization_id").notNull(),
        projectId: uuid("project_id").notNull(),
        name: text("name").notNull(),
        kind: mirrorKind("kind").notNull(),
        endpoint: text("endpoint"),
        endpointCredentialsEncrypted: text("endpoint_credentials_encrypted"),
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
        check(
            "storage_mirrors_https",
            sql`${table.publicBaseUrl}
        ~ '^https://'`,
        ),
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
        check(
            "storage_mirrors_group_format",
            sql`${table.groupName}
        ~ '^[a-z0-9][a-z0-9-]{0,31}$'`,
        ),
        check(
            "storage_mirrors_priority_nonnegative",
            sql`${table.priority}
        >= 0`,
        ),
    ],
);

export const objectMirrorStates = pgTable(
    "object_mirror_states",
    {
        objectKey: text("object_key").notNull(),
        mirrorId: uuid("mirror_id")
            .notNull()
            .references(() => storageMirrors.id, { onDelete: "cascade" }),
        organizationId: uuid("organization_id").notNull(),
        projectId: uuid("project_id").notNull(),
        objectSize: bigint("object_size", { mode: "number" }).notNull(),
        objectSha256: text("object_sha256").notNull(),
        state: objectMirrorState("state").default("pending").notNull(),
        remotePath: text("remote_path"),
        remoteSize: bigint("remote_size", { mode: "number" }),
        remoteSha256: text("remote_sha256"),
        verifiedAt: timestampColumn("verified_at"),
        errorCode: text("error_code"),
        attempts: integer("attempts").default(0).notNull(),
        jobId: uuid("job_id"),
        generation: integer("generation"),
        nextRetryAt: timestampColumn("next_retry_at"),
        updatedAt: timestampColumn("updated_at")
            .defaultNow()
            .$onUpdate(() => new Date())
            .notNull(),
    },
    (table) => [
        primaryKey({ columns: [table.objectKey, table.mirrorId] }),
        index("object_mirror_states_state_idx").on(table.state, table.nextRetryAt),
        index("object_mirror_states_project_idx").on(table.projectId),
        index("object_mirror_states_project_key_idx").on(table.projectId, table.objectKey),
        index("object_mirror_states_mirror_idx").on(table.mirrorId),
        index("object_mirror_states_job_idx").on(table.jobId),
        check(
            "object_mirror_states_sha256_format",
            sql`${table.objectSha256}
            ~ '^[0-9a-f]{64}$'`,
        ),
        check(
            "object_mirror_states_size_positive",
            sql`${table.objectSize}
        > 0`,
        ),
        check(
            "object_mirror_states_attempts_nonnegative",
            sql`${table.attempts}
        >= 0`,
        ),
    ],
);

export type StorageMirror = typeof storageMirrors.$inferSelect;
export type ObjectMirrorState = typeof objectMirrorStates.$inferSelect;
