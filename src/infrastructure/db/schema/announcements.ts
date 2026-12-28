import { sql } from "drizzle-orm";
import {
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
    uuid,
} from "drizzle-orm/pg-core";

import { user } from "./auth";
import { announcementStateValues } from "./enums";
import { projects } from "./projects";

const timestampColumn = (name: string) => timestamp(name, { withTimezone: true });

export const announcementState = pgEnum("announcement_state", announcementStateValues);

export type AnnouncementAction = {
    label: string;
    url: string;
};

export const announcements = pgTable(
    "announcements",
    {
        id: uuid("id").defaultRandom().primaryKey(),
        organizationId: uuid("organization_id").notNull(),
        projectId: uuid("project_id").notNull(),
        state: announcementState("state").default("draft").notNull(),
        startsAt: timestampColumn("starts_at"),
        endsAt: timestampColumn("ends_at"),
        publishedAt: timestampColumn("published_at"),
        pinned: boolean("pinned").default(false).notNull(),
        scopeChannels: text("scope_channels")
            .array()
            .default(
                sql`ARRAY
            []::text[]`,
            )
            .notNull(),
        scopePlatforms: text("scope_platforms")
            .array()
            .default(
                sql`ARRAY
            []::text[]`,
            )
            .notNull(),
        scopePackages: text("scope_packages")
            .array()
            .default(
                sql`ARRAY
            []::text[]`,
            )
            .notNull(),
        sourceVersion: integer("source_version").default(1).notNull(),
        rowVersion: integer("row_version").default(1).notNull(),
        createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
        createdAt: timestampColumn("created_at").defaultNow().notNull(),
        updatedAt: timestampColumn("updated_at")
            .defaultNow()
            .$onUpdate(() => new Date())
            .notNull(),
    },
    (table) => [
        index("announcements_project_state_idx").on(
            table.projectId,
            table.state,
            table.publishedAt,
        ),
        foreignKey({
            columns: [table.organizationId, table.projectId],
            foreignColumns: [projects.organizationId, projects.id],
            name: "announcements_project_fk",
        }).onDelete("cascade"),
        check(
            "announcements_source_version_positive",
            sql`${table.sourceVersion}
        > 0`,
        ),
        check(
            "announcements_row_version_positive",
            sql`${table.rowVersion}
        > 0`,
        ),
        check(
            "announcements_time_window",
            sql`${table.startsAt}
            IS NULL OR
            ${table.endsAt}
            IS
            NULL
            OR
            ${table.endsAt}
            >
            ${table.startsAt}`,
        ),
    ],
);

export const announcementTranslations = pgTable(
    "announcement_translations",
    {
        announcementId: uuid("announcement_id")
            .notNull()
            .references(() => announcements.id, { onDelete: "cascade" }),
        locale: text("locale").notNull(),
        title: text("title").notNull(),
        bodyMarkdown: text("body_markdown").notNull(),
        actions: jsonb("actions")
            .$type<AnnouncementAction[]>()
            .default(sql`'[]'::jsonb`)
            .notNull(),
        sourceVersion: integer("source_version").notNull(),
        reviewedAt: timestampColumn("reviewed_at"),
        createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
        createdAt: timestampColumn("created_at").defaultNow().notNull(),
        updatedAt: timestampColumn("updated_at")
            .defaultNow()
            .$onUpdate(() => new Date())
            .notNull(),
    },
    (table) => [
        primaryKey({ columns: [table.announcementId, table.locale] }),
        index("announcement_translations_locale_idx").on(table.locale),
    ],
);

export type Announcement = typeof announcements.$inferSelect;
export type AnnouncementTranslation = typeof announcementTranslations.$inferSelect;
