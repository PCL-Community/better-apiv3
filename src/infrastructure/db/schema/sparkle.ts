import { sql } from "drizzle-orm";
import {
    type AnyPgColumn,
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
    uniqueIndex,
    uuid,
} from "drizzle-orm/pg-core";

import { user } from "./auth";
import { automationPlans } from "./automation";
import { channels, projects, projectTargets } from "./projects";
import { publicationKind, publicationState } from "./publishing";
import { artifacts } from "./releases";

const timestampColumn = (name: string) => timestamp(name, { withTimezone: true });

export const projectSparkleConfigs = pgTable(
    "project_sparkle_configs",
    {
        projectId: uuid("project_id").primaryKey(),
        organizationId: uuid("organization_id").notNull(),
        enabled: boolean("enabled").default(false).notNull(),
        bundleIdentifier: text("bundle_identifier").notNull(),
        feedTitle: text("feed_title").notNull(),
        feedDescription: text("feed_description").default("").notNull(),
        defaultMinMacosVersion: text("default_min_macos_version").default("13.0.0").notNull(),
        notesMode: text("notes_mode").default("inline_markdown").notNull(),
        enclosureBaseUrl: text("enclosure_base_url"),
        includeMirrorsExtension: boolean("include_mirrors_extension").default(true).notNull(),
        createdAt: timestampColumn("created_at").defaultNow().notNull(),
        updatedAt: timestampColumn("updated_at")
            .defaultNow()
            .$onUpdate(() => new Date())
            .notNull(),
    },
    (table) => [
        foreignKey({
            columns: [table.organizationId, table.projectId],
            foreignColumns: [projects.organizationId, projects.id],
            name: "project_sparkle_configs_project_fk",
        }).onDelete("cascade"),
        check(
            "project_sparkle_configs_bundle_id_format",
            sql`${table.bundleIdentifier}
            ~ '^[A-Za-z0-9-]+(\\.[A-Za-z0-9-]+)+$'`,
        ),
        check(
            "project_sparkle_configs_min_macos_format",
            sql`${table.defaultMinMacosVersion}
            ~ '^\\d+\\.\\d+(?:\\.\\d+)?$'`,
        ),
        check(
            "project_sparkle_configs_notes_mode",
            sql`${table.notesMode}
            IN ('inline_markdown', 'external_html')`,
        ),
        check(
            "project_sparkle_configs_enclosure_url_https",
            sql`${table.enclosureBaseUrl}
            IS NULL OR
            ${table.enclosureBaseUrl}
            ~
            '^https://[^/\\s]+(?:/[^\\s]*)?$'`,
        ),
    ],
);

export const sparkleArtifactMetadata = pgTable(
    "sparkle_artifact_metadata",
    {
        artifactId: uuid("artifact_id")
            .primaryKey()
            .references(() => artifacts.id, { onDelete: "cascade" }),
        organizationId: uuid("organization_id").notNull(),
        projectId: uuid("project_id").notNull(),
        sparkleVersion: text("sparkle_version").notNull(),
        shortVersionString: text("short_version_string").notNull(),
        minMacosVersion: text("min_macos_version"),
        maxMacosVersion: text("max_macos_version"),
        installationType: text("installation_type").default("application").notNull(),
        criticalUpdate: boolean("critical_update").default(false).notNull(),
        phasedRolloutIntervalSeconds: integer("phased_rollout_interval_seconds"),
        appleTeamId: text("apple_team_id"),
        createdAt: timestampColumn("created_at").defaultNow().notNull(),
        updatedAt: timestampColumn("updated_at")
            .defaultNow()
            .$onUpdate(() => new Date())
            .notNull(),
    },
    (table) => [
        index("sparkle_artifact_metadata_project_idx").on(table.projectId),
        foreignKey({
            columns: [table.organizationId, table.projectId],
            foreignColumns: [projects.organizationId, projects.id],
            name: "sparkle_artifact_metadata_project_fk",
        }).onDelete("cascade"),
        check(
            "sparkle_artifact_metadata_min_macos_format",
            sql`${table.minMacosVersion}
            IS NULL OR
            ${table.minMacosVersion}
            ~
            '^\\d+\\.\\d+(?:\\.\\d+)?$'`,
        ),
        check(
            "sparkle_artifact_metadata_max_macos_format",
            sql`${table.maxMacosVersion}
            IS NULL OR
            ${table.maxMacosVersion}
            ~
            '^\\d+\\.\\d+(?:\\.\\d+)?$'`,
        ),
        check(
            "sparkle_artifact_metadata_installation_type",
            sql`${table.installationType}
            IN ('application', 'package')`,
        ),
        check(
            "sparkle_artifact_metadata_phased_rollout_positive",
            sql`${table.phasedRolloutIntervalSeconds}
            IS NULL OR
            ${table.phasedRolloutIntervalSeconds}
            >
            0`,
        ),
        check(
            "sparkle_artifact_metadata_team_id_format",
            sql`${table.appleTeamId}
            IS NULL OR
            ${table.appleTeamId}
            ~
            '^[A-Z0-9]{10}$'`,
        ),
    ],
);

export const sparklePublications = pgTable(
    "sparkle_publications",
    {
        id: uuid("id").defaultRandom().primaryKey(),
        organizationId: uuid("organization_id").notNull(),
        projectId: uuid("project_id").notNull(),
        channelId: uuid("channel_id")
            .notNull()
            .references(() => channels.id, { onDelete: "cascade" }),
        targetId: uuid("target_id")
            .notNull()
            .references(() => projectTargets.id, { onDelete: "no action" }),
        releaseId: uuid("release_id").references(() => automationPlans.id, {
            onDelete: "set null",
        }),
        kind: publicationKind("kind").default("release").notNull(),
        deploymentSequence: integer("deployment_sequence").notNull(),
        publicationSequence: integer("publication_sequence").notNull(),
        objectKey: text("object_key").notNull(),
        sha256: text("sha256").notNull(),
        signaturePolicySnapshot: jsonb("signature_policy_snapshot")
            .$type<Record<string, unknown>>()
            .notNull(),
        expiresAt: timestampColumn("expires_at").notNull(),
        state: publicationState("state").default("awaiting_signature").notNull(),
        renewedFromId: uuid("renewed_from_id").references(
            (): AnyPgColumn => sparklePublications.id,
            { onDelete: "set null" },
        ),
        createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
        createdAt: timestampColumn("created_at").defaultNow().notNull(),
        verifiedAt: timestampColumn("verified_at"),
        publishedAt: timestampColumn("published_at"),
    },
    (table) => [
        uniqueIndex("sparkle_publications_sequence_idx").on(
            table.channelId,
            table.targetId,
            table.publicationSequence,
        ),
        index("sparkle_publications_sha_idx").on(table.sha256),
        index("sparkle_publications_project_state_idx").on(table.projectId, table.state),
        index("sparkle_publications_expires_idx").on(table.state, table.expiresAt),
        foreignKey({
            columns: [table.organizationId, table.projectId],
            foreignColumns: [projects.organizationId, projects.id],
            name: "sparkle_publications_project_fk",
        }).onDelete("cascade"),
        foreignKey({
            columns: [table.organizationId, table.channelId],
            foreignColumns: [channels.organizationId, channels.id],
            name: "sparkle_publications_channel_fk",
        }).onDelete("cascade"),
        check(
            "sparkle_publications_deployment_sequence_positive",
            sql`${table.deploymentSequence}
            > 0`,
        ),
        check(
            "sparkle_publications_sequence_positive",
            sql`${table.publicationSequence}
            > 0`,
        ),
        check(
            "sparkle_publications_sha256",
            sql`${table.sha256}
        ~ '^[0-9a-f]{64}$'`,
        ),
    ],
);

export const sparkleSignatures = pgTable(
    "sparkle_signatures",
    {
        id: uuid("id").defaultRandom().primaryKey(),
        organizationId: uuid("organization_id").notNull(),
        projectId: uuid("project_id").notNull(),
        publicationId: uuid("publication_id")
            .notNull()
            .references(() => sparklePublications.id, { onDelete: "cascade" }),
        scheme: text("scheme").notNull(),
        keyId: text("key_id").notNull(),
        signatureBase64: text("signature_base64").notNull(),
        verifiedAt: timestampColumn("verified_at").defaultNow().notNull(),
        createdAt: timestampColumn("created_at").defaultNow().notNull(),
    },
    (table) => [
        uniqueIndex("sparkle_signatures_publication_scheme_key_idx").on(
            table.publicationId,
            table.scheme,
            table.keyId,
        ),
        foreignKey({
            columns: [table.organizationId, table.projectId],
            foreignColumns: [projects.organizationId, projects.id],
            name: "sparkle_signatures_project_fk",
        }).onDelete("cascade"),
        check(
            "sparkle_signatures_scheme",
            sql`${table.scheme}
        IN ('ml-dsa-87', 'rsa-4096')`,
        ),
        check(
            "sparkle_signatures_key_id_format",
            sql`${table.keyId}
        ~ '^[0-9a-f]{64}$'`,
        ),
    ],
);

export const channelSparklePointers = pgTable(
    "channel_sparkle_pointers",
    {
        channelId: uuid("channel_id")
            .notNull()
            .references(() => channels.id, { onDelete: "cascade" }),
        targetId: uuid("target_id")
            .notNull()
            .references(() => projectTargets.id, { onDelete: "cascade" }),
        publicationId: uuid("publication_id")
            .notNull()
            .references(() => sparklePublications.id, { onDelete: "no action" }),
        updatedAt: timestampColumn("updated_at").defaultNow().notNull(),
    },
    (table) => [
        primaryKey({ columns: [table.channelId, table.targetId] }),
        index("channel_sparkle_pointers_publication_idx").on(table.publicationId),
    ],
);

export type ProjectSparkleConfig = typeof projectSparkleConfigs.$inferSelect;
export type SparkleArtifactMetadata = typeof sparkleArtifactMetadata.$inferSelect;
export type SparklePublication = typeof sparklePublications.$inferSelect;
export type SparkleSignature = typeof sparkleSignatures.$inferSelect;
export type ChannelSparklePointer = typeof channelSparklePointers.$inferSelect;
