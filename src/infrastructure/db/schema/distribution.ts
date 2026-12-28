import { boolean, jsonb, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { automationPlans } from "./automation";

export const distributionJobs = pgTable(
    "distribution_jobs",
    {
        planId: uuid("plan_id")
            .notNull()
            .references(() => automationPlans.id, { onDelete: "cascade" }),
        destination: text("destination", { enum: ["apt", "rpm", "sparkle", "mirrors"] }).notNull(),
        arch: text("arch").notNull().default("all"),
        state: text("state", { enum: ["pending", "preparing", "ready", "active", "failed"] })
            .notNull()
            .default("pending"),
        withdrawn: boolean("withdrawn").default(false).notNull(),
        error: text("error"),
        publicationId: uuid("publication_id"),
        pendingPublicationId: uuid("pending_publication_id"),
        pendingHash: text("pending_hash"),
        retryAt: timestamp("retry_at", { withTimezone: true }),
        previousId: uuid("previous_id"),
        packageIds: jsonb("package_ids").$type<string[]>().notNull().default([]),
        configHash: text("config_hash"),
        updatedAt: timestamp("updated_at", { withTimezone: true })
            .notNull()
            .defaultNow()
            .$onUpdate(() => new Date()),
    },
    (t) => [primaryKey({ columns: [t.planId, t.destination, t.arch] })],
);

export type DistributionJob = typeof distributionJobs.$inferSelect;
