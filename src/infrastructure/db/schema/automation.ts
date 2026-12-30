import type { AutomationSettings, SignedHead } from "@/modules/automation/protocol";
import { sql } from "drizzle-orm";
import {
    type AnyPgColumn,
    bigint,
    boolean,
    check,
    foreignKey,
    index,
    integer,
    jsonb,
    pgTable,
    primaryKey,
    text,
    timestamp,
    unique,
    uniqueIndex,
    uuid,
} from "drizzle-orm/pg-core";
import { channels, projects, projectTargets } from "./projects";
import { releases } from "./releases";

const time = (name: string) => timestamp(name, { withTimezone: true });

export const automationChannels = pgTable(
    "automation_channels",
    {
        channelId: uuid("channel_id")
            .primaryKey()
            .references(() => channels.id, { onDelete: "cascade" }),
        settings: jsonb("settings").$type<AutomationSettings>().notNull(),
        liveSettings: jsonb("live_settings").$type<AutomationSettings>(),
        revision: integer("revision").default(1).notNull(),
        sequence: integer("sequence").default(0).notNull(),
        nextCheck: time("next_check"),
        lastError: text("last_error"),
        paused: boolean("paused").notNull().default(false),
        currentId: uuid("current_id"),
        lastCommit: text("last_commit"),
        delegationSha: text("delegation_sha"),
        signedHead: jsonb("signed_head").$type<SignedHead>(),
        renewAt: time("renew_at"),
        updatedAt: time("updated_at").notNull().defaultNow(),
    },
    (t) => [
        foreignKey({
            name: "automation_channels_current_plan_fk",
            columns: [t.channelId, t.currentId],
            foreignColumns: [automationPlans.channelId, automationPlans.id],
        }),
        check("automation_channel_counters", sql`${t.revision} > 0 and ${t.sequence} >= 0`),
    ],
);

export const planStates = [
    "queued",
    "dispatching",
    "building",
    "signing",
    "releasing",
    "published",
    "failed",
    "cancelled",
] as const;

export type FollowUp = {
    workflow: string;
    inputs: Record<string, string>;
    state: "waiting" | "running" | "failed" | "completed" | "skipped";
    request?: string;
    runId?: number;
    error?: string;
    failures?: number;
};

export const automationPlans = pgTable(
    "automation_plans",
    {
        id: uuid("id")
            .primaryKey()
            .references(() => releases.id, { onDelete: "cascade" }),
        channelId: uuid("channel_id")
            .notNull()
            .references((): AnyPgColumn => automationChannels.channelId),
        revision: integer("revision").notNull(),
        state: text("state", { enum: planStates }).notNull(),
        approvedBy: text("approved_by"),
        approvedAccessVersion: integer("approved_access_version"),
        approvedPolicyVersion: integer("approved_policy_version"),
        approval: text("approval").notNull(),
        approvalKey: text("approval_key"),
        approvalSig: text("approval_sig"),
        scheduledCommit: text("scheduled_commit"),
        buildNumber: integer("build_number").notNull().default(1),
        pastRuns: jsonb("past_runs").$type<number[]>().notNull().default([]),
        githubPublishedAt: time("github_published_at"),
        runId: bigint("run_id", { mode: "number" }),
        runAttempt: integer("run_attempt").notNull().default(1),
        preparation: jsonb("preparation").$type<SignedHead>(),
        indexBytes: text("index_bytes"),
        indexSha: text("index_sha"),
        head: text("head"),
        signatures: jsonb("signatures").$type<SignedHead["signatures"]>().notNull().default([]),
        publishedAt: time("published_at"),
        externalId: bigint("external_id", { mode: "number" }),
        followUps: jsonb("follow_ups").$type<FollowUp[]>().notNull().default([]),
        followUpAt: time("follow_up_at"),
        nextTick: time("next_tick").notNull().defaultNow(),
        attempts: integer("attempts").default(0).notNull(),
        error: text("error"),
        createdAt: time("created_at").notNull().defaultNow(),
    },
    (t) => [
        unique("automation_channel_plan").on(t.channelId, t.id),
        check(
            "automation_plan_counters",
            sql`${t.revision} > 0 and ${t.buildNumber} > 0 and ${t.runAttempt} > 0 and ${t.attempts} >= 0`,
        ),
        uniqueIndex("automation_open_plan").on(t.channelId).where(sql`${t.state}
        not in ('published','failed','cancelled')`),
        uniqueIndex("automation_scheduled_commit").on(t.channelId, t.scheduledCommit),
        index("automation_plans_tick").on(t.nextTick, t.state),
        index("automation_follow_up_tick")
            .on(t.followUpAt)
            .where(sql`${t.followUpAt} is not null`),
        index("automation_plans_index").on(t.indexSha),
    ],
);

export const automationFiles = pgTable(
    "automation_files",
    {
        planId: uuid("plan_id")
            .notNull()
            .references(() => automationPlans.id, { onDelete: "cascade" }),
        name: text("name").notNull(),
        size: bigint("size", { mode: "number" }).notNull(),
        metadata: text("metadata").notNull(),
        token: text("token").notNull(),
        derived: boolean("derived").notNull().default(false),
        objectKey: text("object_key").notNull(),
        targetId: uuid("target_id").references(() => projectTargets.id),
    },
    (t) => [
        primaryKey({ columns: [t.planId, t.name] }),
        check("automation_file_positive_size", sql`${t.size} > 0`),
        uniqueIndex("automation_files_target").on(t.planId, t.targetId),
    ],
);

export type AutomationPlan = typeof automationPlans.$inferSelect;
export type AutomationChannel = typeof automationChannels.$inferSelect;

export const buildProfiles = pgTable("build_profiles", {
    projectId: uuid("project_id")
        .primaryKey()
        .references(() => projects.id, { onDelete: "cascade" }),
    profile: jsonb("profile")
        .$type<import("@/modules/automation/profile").BuildProfile>()
        .notNull(),
});

export const unsignedNightlyReceipts = pgTable("unsigned_nightly_receipts", {
    id: uuid("id").primaryKey(),
    channelId: uuid("channel_id")
        .notNull()
        .references(() => channels.id, { onDelete: "cascade" }),
    digest: text("digest").notNull(),
    commit: text("commit").notNull(),
});

export const releaseDrafts = pgTable(
    "release_drafts",
    {
        id: uuid("id").defaultRandom().primaryKey(),
        projectId: uuid("project_id")
            .notNull()
            .references(() => projects.id, { onDelete: "cascade" }),
        channelId: uuid("channel_id")
            .notNull()
            .references(() => channels.id, { onDelete: "restrict" }),
        version: text("version").notNull(),
        translations: jsonb("translations").$type<Record<string, string>>().notNull(),
        revision: integer("revision").notNull().default(1),
        createdAt: time("created_at").notNull().defaultNow(),
        updatedAt: time("updated_at").notNull().defaultNow(),
    },
    (t) => [index("release_drafts_project").on(t.projectId, t.updatedAt)],
);

export const projectDelegations = pgTable(
    "project_delegations",
    {
        projectId: uuid("project_id")
            .notNull()
            .references(() => projects.id, { onDelete: "cascade" }),
        revision: integer("revision").notNull(),
        digest: text("digest").notNull(),
        bundle: text("bundle").notNull(),
        expiresAt: time("expires_at").notNull(),
    },
    (t) => [
        primaryKey({ columns: [t.projectId, t.revision] }),
        unique("delegation_digest").on(t.projectId, t.digest),
    ],
);

export const platformCounters = pgTable("platform_counters", {
    projectId: uuid("project_id")
        .primaryKey()
        .references(() => projects.id, { onDelete: "cascade" }),
    macBuild: integer("mac_build").notNull(),
});

export const automationHistory = pgTable(
    "automation_history",
    {
        id: uuid("id").primaryKey().defaultRandom(),
        planId: uuid("plan_id")
            .notNull()
            .references(() => automationPlans.id, { onDelete: "cascade" }),
        state: text("state", { enum: planStates }).notNull(),
        buildNumber: integer("build_number").notNull(),
        runId: bigint("run_id", { mode: "number" }),
        head: text("head"),
        signatures: jsonb("signatures").$type<SignedHead["signatures"]>().notNull(),
        error: text("error"),
        recordedAt: time("recorded_at").notNull().defaultNow(),
    },
    (t) => [index("automation_history_plan_idx").on(t.planId, t.recordedAt)],
);
