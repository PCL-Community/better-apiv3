import { sql } from "drizzle-orm";
import {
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

import { organizations } from "./app";
import { user } from "./auth";
import { jobKindValues, jobStateValues } from "./enums";
import { projects } from "./projects";

const timestampColumn = (name: string) => timestamp(name, { withTimezone: true });

export const jobKind = pgEnum("job_kind", jobKindValues);
export const jobState = pgEnum("job_state", jobStateValues);

export const jobs = pgTable(
    "jobs",
    {
        id: uuid("id").defaultRandom().primaryKey(),
        organizationId: uuid("organization_id")
            .notNull()
            .references(() => organizations.id, { onDelete: "cascade" }),
        projectId: uuid("project_id")
            .notNull()
            .references(() => projects.id, { onDelete: "cascade" }),
        kind: jobKind("kind").notNull(),
        state: jobState("state").default("queued").notNull(),
        stage: text("stage"),
        progress: integer("progress"),
        attempt: integer("attempt").default(0).notNull(),
        maxAttempts: integer("max_attempts").default(3).notNull(),
        executionGeneration: integer("execution_generation").default(0).notNull(),
        leaseOwner: text("lease_owner"),
        leaseExpiresAt: timestampColumn("lease_expires_at"),
        heartbeatAt: timestampColumn("heartbeat_at"),
        cancelRequestedAt: timestampColumn("cancel_requested_at"),
        errorCode: text("error_code"),
        errorMessage: text("error_message"),
        payload: jsonb("payload").$type<Record<string, unknown>>().default({}).notNull(),
        result: jsonb("result").$type<Record<string, unknown> | null>(),
        revision: integer("revision").default(1).notNull(),
        createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
        createdAt: timestampColumn("created_at").defaultNow().notNull(),
        startedAt: timestampColumn("started_at"),
        finishedAt: timestampColumn("finished_at"),
        updatedAt: timestampColumn("updated_at")
            .defaultNow()
            .$onUpdate(() => new Date())
            .notNull(),
    },
    (table) => [
        index("jobs_project_created_idx").on(table.projectId, table.createdAt, table.id),
        index("jobs_state_idx").on(table.state),
        index("jobs_lease_idx").on(table.state, table.leaseExpiresAt),
        check("jobs_attempt_nonnegative", sql`${table.attempt}
        >= 0`),
        check("jobs_max_attempts_positive", sql`${table.maxAttempts}
        > 0`),
        check(
            "jobs_progress_range",
            sql`${table.progress}
            IS NULL OR (
            ${table.progress}
            >=
            0
            AND
            ${table.progress}
            <=
            100
            )`,
        ),
        check("jobs_revision_positive", sql`${table.revision}
        > 0`),
    ],
);

export const jobDispatches = pgTable(
    "job_dispatches",
    {
        jobId: uuid("job_id")
            .notNull()
            .references(() => jobs.id, { onDelete: "cascade" }),
        dispatchGeneration: integer("dispatch_generation").notNull(),
        nextDispatchAt: timestampColumn("next_dispatch_at").defaultNow().notNull(),
        dispatchedAt: timestampColumn("dispatched_at"),
        createdAt: timestampColumn("created_at").defaultNow().notNull(),
    },
    (table) => [
        primaryKey({ columns: [table.jobId, table.dispatchGeneration] }),
        index("job_dispatches_due_idx").on(table.nextDispatchAt),
        index("job_dispatches_pending_idx")
            .on(table.nextDispatchAt, table.jobId)
            .where(sql`${table.dispatchedAt}
            IS NULL`),
        index("job_dispatches_job_dispatched_idx").on(table.jobId, table.dispatchedAt),
        check("job_dispatches_generation_positive", sql`${table.dispatchGeneration}
        > 0`),
    ],
);

export const jobAttempts = pgTable(
    "job_attempts",
    {
        jobId: uuid("job_id")
            .notNull()
            .references(() => jobs.id, { onDelete: "cascade" }),
        attempt: integer("attempt").notNull(),
        dispatchGeneration: integer("dispatch_generation").notNull(),
        state: text("state").notNull(),
        workerId: text("worker_id"),
        startedAt: timestampColumn("started_at").defaultNow().notNull(),
        finishedAt: timestampColumn("finished_at"),
        errorCode: text("error_code"),
        errorMessage: text("error_message"),
    },
    (table) => [
        primaryKey({ columns: [table.jobId, table.attempt] }),
        index("job_attempts_generation_idx").on(table.jobId, table.dispatchGeneration),
        check("job_attempts_attempt_positive", sql`${table.attempt}
        > 0`),
    ],
);

export const idempotencyRecords = pgTable(
    "idempotency_records",
    {
        id: uuid("id").defaultRandom().primaryKey(),
        organizationId: uuid("organization_id")
            .notNull()
            .references(() => organizations.id, { onDelete: "cascade" }),
        actorUserId: text("actor_user_id")
            .notNull()
            .references(() => user.id, { onDelete: "cascade" }),
        method: text("method").notNull(),
        path: text("path").notNull(),
        key: text("key").notNull(),
        requestHash: text("request_hash").notNull(),
        status: text("status").default("processing").notNull(),
        resourceType: text("resource_type"),
        resourceId: text("resource_id"),
        responseStatus: integer("response_status"),
        responseBody: jsonb("response_body").$type<Record<string, unknown> | null>(),
        createdAt: timestampColumn("created_at").defaultNow().notNull(),
        expiresAt: timestampColumn("expires_at").notNull(),
    },
    (table) => [
        uniqueIndex("idempotency_records_scope_key_idx").on(
            table.organizationId,
            table.actorUserId,
            table.method,
            table.path,
            table.key,
        ),
        index("idempotency_records_expires_idx").on(table.expiresAt),
        check(
            "idempotency_records_status",
            sql`${table.status}
            IN ('processing', 'completed')`,
        ),
        check(
            "idempotency_records_request_hash_format",
            sql`${table.requestHash}
            ~ '^[0-9a-f]{64}$'`,
        ),
    ],
);

export type Job = typeof jobs.$inferSelect;
export type JobDispatch = typeof jobDispatches.$inferSelect;
export type JobAttempt = typeof jobAttempts.$inferSelect;
export type IdempotencyRecord = typeof idempotencyRecords.$inferSelect;
