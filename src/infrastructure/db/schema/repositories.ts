import { sql } from "drizzle-orm";
import {
    bigint,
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
    uniqueIndex,
    uuid,
} from "drizzle-orm/pg-core";

import { user } from "./auth";
import { repoFormatValues } from "./enums";
import { channels, projects, projectTargets } from "./projects";
import { releases } from "./releases";

const timestampColumn = (name: string) => timestamp(name, { withTimezone: true });

export const repoFormat = pgEnum("repo_format", repoFormatValues);

export const repoKeyrings = pgTable(
    "repo_keyrings",
    {
        projectId: uuid("project_id")
            .notNull()
            .references(() => projects.id, { onDelete: "cascade" }),
        format: repoFormat("format").notNull(),
        sha256: text("sha256").notNull(),
        bytesBase64: text("bytes_base64").notNull(),
    },
    (table) => [primaryKey({ columns: [table.projectId, table.format, table.sha256] })],
);

export const projectRepoConfigs = pgTable(
    "project_repo_configs",
    {
        id: uuid("id").defaultRandom().primaryKey(),
        organizationId: uuid("organization_id").notNull(),
        projectId: uuid("project_id").notNull(),
        format: repoFormat("format").notNull(),
        enabled: boolean("enabled").default(false).notNull(),
        allowedPackageNames: text("allowed_package_names").array().notNull(),
        aptOrigin: text("apt_origin").default("").notNull(),
        aptLabel: text("apt_label").default("").notNull(),
        aptComponent: text("apt_component").default("main").notNull(),
        aptValidUntilDays: integer("apt_valid_until_days").default(14).notNull(),
        rpmRequirePackageSig: boolean("rpm_require_package_sig").default(true).notNull(),
        retentionDays: integer("retention_days").default(30).notNull(),
        maxVersionsPerChannel: integer("max_versions_per_channel").default(5).notNull(),
        createdAt: timestampColumn("created_at").defaultNow().notNull(),
        updatedAt: timestampColumn("updated_at")
            .defaultNow()
            .$onUpdate(() => new Date())
            .notNull(),
    },
    (table) => [
        uniqueIndex("project_repo_configs_project_format_idx").on(table.projectId, table.format),
        foreignKey({
            columns: [table.organizationId, table.projectId],
            foreignColumns: [projects.organizationId, projects.id],
            name: "project_repo_configs_project_fk",
        }).onDelete("cascade"),
        check(
            "project_repo_configs_allowed_packages_nonempty",
            sql`cardinality
            (
            ${table.allowedPackageNames}
            )
            >
            0`,
        ),
        check(
            "project_repo_configs_apt_component_format",
            sql`${table.aptComponent}
            ~ '^[a-z0-9][a-z0-9-]{0,31}$'`,
        ),
        check(
            "project_repo_configs_apt_valid_days_range",
            sql`${table.aptValidUntilDays}
            BETWEEN 1 AND 90`,
        ),
        check(
            "project_repo_configs_retention_days_range",
            sql`${table.retentionDays}
            BETWEEN 1 AND 365`,
        ),
        check(
            "project_repo_configs_max_versions_range",
            sql`${table.maxVersionsPerChannel}
            BETWEEN 1 AND 50`,
        ),
    ],
);

export const repoPackages = pgTable(
    "repo_packages",
    {
        id: uuid("id").defaultRandom().primaryKey(),
        organizationId: uuid("organization_id").notNull(),
        projectId: uuid("project_id").notNull(),
        releaseId: uuid("release_id")
            .notNull()
            .references(() => releases.id, { onDelete: "restrict" }),
        targetId: uuid("target_id")
            .notNull()
            .references(() => projectTargets.id, { onDelete: "no action" }),
        format: repoFormat("format").notNull(),
        packageName: text("package_name"),
        packageVersion: text("package_version"),
        epoch: text("epoch"),
        releaseTag: text("release_tag"),
        repoArch: text("repo_arch").notNull(),
        fileName: text("file_name").notNull(),
        objectKey: text("object_key"),
        declaredSha256: text("declared_sha256").notNull(),
        verifiedSha256: text("verified_sha256"),
        declaredSize: bigint("declared_size", { mode: "number" }).notNull(),
        verifiedSize: bigint("verified_size", { mode: "number" }),
        controlMetadata: jsonb("control_metadata").$type<Record<string, unknown>>(),
        rpmSigFingerprints: text("rpm_sig_fingerprints")
            .array()
            .default(
                sql`ARRAY
            []::text[]`,
            )
            .notNull(),
        state: text("state").default("verifying").notNull(),
        errorCode: text("error_code"),
        deleteAfterAt: timestampColumn("delete_after_at"),
        createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
        verifiedAt: timestampColumn("verified_at"),
        createdAt: timestampColumn("created_at").defaultNow().notNull(),
        updatedAt: timestampColumn("updated_at")
            .defaultNow()
            .$onUpdate(() => new Date())
            .notNull(),
    },
    (table) => [
        uniqueIndex("repo_packages_release_target_idx").on(table.releaseId, table.targetId),
        uniqueIndex("repo_packages_verified_nevra_idx").on(
            table.projectId,
            table.format,
            table.packageName,
            table.packageVersion,
            table.repoArch,
        ).where(sql`${table.state}
            IN ('verified', 'retired')`),
        index("repo_packages_project_state_idx").on(table.projectId, table.format, table.state),
        index("repo_packages_delete_after_idx").on(table.state, table.deleteAfterAt)
            .where(sql`${table.deleteAfterAt}
            IS NOT NULL`),
        foreignKey({
            columns: [table.organizationId, table.projectId],
            foreignColumns: [projects.organizationId, projects.id],
            name: "repo_packages_project_fk",
        }).onDelete("cascade"),
        check(
            "repo_packages_repo_arch",
            sql`${table.repoArch}
            IN ('amd64', 'arm64', 'x86_64', 'aarch64')`,
        ),
        check(
            "repo_packages_state",
            sql`${table.state}
            IN ('verifying', 'verified', 'rejected', 'retired')`,
        ),
        check(
            "repo_packages_declared_sha256_format",
            sql`${table.declaredSha256}
            ~ '^[0-9a-f]{64}$'`,
        ),
        check(
            "repo_packages_verified_sha256_format",
            sql`${table.verifiedSha256}
            IS NULL OR
            ${table.verifiedSha256}
            ~
            '^[0-9a-f]{64}$'`,
        ),
        check(
            "repo_packages_declared_size_range",
            sql`${table.declaredSize}
            > 0 AND
            ${table.declaredSize}
            <=
            2147483648`,
        ),
        check(
            "repo_packages_verified_size_range",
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

export const channelRepoMemberships = pgTable(
    "channel_repo_memberships",
    {
        id: uuid("id").defaultRandom().primaryKey(),
        organizationId: uuid("organization_id").notNull(),
        projectId: uuid("project_id").notNull(),
        channelId: uuid("channel_id")
            .notNull()
            .references(() => channels.id, { onDelete: "cascade" }),
        format: repoFormat("format").notNull(),
        repoPackageId: uuid("repo_package_id")
            .notNull()
            .references(() => repoPackages.id, { onDelete: "restrict" }),
        addedBy: text("added_by").references(() => user.id, { onDelete: "set null" }),
        addedAt: timestampColumn("added_at").defaultNow().notNull(),
        removedAt: timestampColumn("removed_at"),
    },
    (table) => [
        uniqueIndex("channel_repo_memberships_active_idx").on(
            table.channelId,
            table.format,
            table.repoPackageId,
        ).where(sql`${table.removedAt}
            IS NULL`),
        index("channel_repo_memberships_channel_idx").on(table.channelId, table.format),
        index("channel_repo_memberships_package_idx").on(table.repoPackageId),
        foreignKey({
            columns: [table.organizationId, table.projectId],
            foreignColumns: [projects.organizationId, projects.id],
            name: "channel_repo_memberships_project_fk",
        }).onDelete("cascade"),
        foreignKey({
            columns: [table.organizationId, table.channelId],
            foreignColumns: [channels.organizationId, channels.id],
            name: "channel_repo_memberships_channel_fk",
        }).onDelete("cascade"),
    ],
);

export const repoPublications = pgTable(
    "repo_publications",
    {
        id: uuid("id").defaultRandom().primaryKey(),
        organizationId: uuid("organization_id").notNull(),
        projectId: uuid("project_id").notNull(),
        channelId: uuid("channel_id")
            .notNull()
            .references(() => channels.id, { onDelete: "cascade" }),
        format: repoFormat("format").notNull(),
        repoArch: text("repo_arch"),
        publicationSequence: integer("publication_sequence").notNull(),
        source: text("source").notNull(),
        state: text("state").default("building").notNull(),
        unsignedEntryKey: text("unsigned_entry_key"),
        unsignedEntrySha256: text("unsigned_entry_sha256"),
        signedEntryKey: text("signed_entry_key"),
        detachedSigKey: text("detached_sig_key"),
        signingKeyId: text("signing_key_id"),
        validUntil: timestampColumn("valid_until"),
        packageCount: integer("package_count").default(0).notNull(),
        errorCode: text("error_code"),
        errorMessage: text("error_message"),
        deleteAfterAt: timestampColumn("delete_after_at"),
        createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
        createdAt: timestampColumn("created_at").defaultNow().notNull(),
        verifiedAt: timestampColumn("verified_at"),
        publishedAt: timestampColumn("published_at"),
    },
    (table) => [
        uniqueIndex("repo_publications_sequence_idx").on(
            table.channelId,
            table.format,
            sql`COALESCE(
            ${table.repoArch},
            '__all__'
            )`,
            table.publicationSequence,
        ),
        index("repo_publications_project_state_idx").on(table.projectId, table.format, table.state),
        index("repo_publications_valid_until_idx").on(table.state, table.validUntil)
            .where(sql`${table.validUntil}
            IS NOT NULL`),
        index("repo_publications_delete_after_idx").on(table.state, table.deleteAfterAt)
            .where(sql`${table.deleteAfterAt}
            IS NOT NULL`),
        foreignKey({
            columns: [table.organizationId, table.projectId],
            foreignColumns: [projects.organizationId, projects.id],
            name: "repo_publications_project_fk",
        }).onDelete("cascade"),
        foreignKey({
            columns: [table.organizationId, table.channelId],
            foreignColumns: [channels.organizationId, channels.id],
            name: "repo_publications_channel_fk",
        }).onDelete("cascade"),
        check(
            "repo_publications_sequence_positive",
            sql`${table.publicationSequence}
        > 0`,
        ),
        check(
            "repo_publications_source",
            sql`${table.source}
            IN ('release', 'withdrawal', 'renewal', 'rebuild')`,
        ),
        check(
            "repo_publications_state",
            sql`${table.state}
            IN ('building', 'awaiting_signature', 'verified', 'rejected', 'superseded')`,
        ),
        check(
            "repo_publications_arch_shape",
            sql`(${table.format} = 'apt' AND ${table.repoArch} IS NULL)
                OR (
                ${table.format}
                =
                'rpm'
                AND
                ${table.repoArch}
                IN
                (
                'x86_64'
                ,
                'aarch64'
                )
                )`,
        ),
        check(
            "repo_publications_unsigned_sha256",
            sql`${table.unsignedEntrySha256}
            IS NULL OR
            ${table.unsignedEntrySha256}
            ~
            '^[0-9a-f]{64}$'`,
        ),
        check(
            "repo_publications_package_count_nonnegative",
            sql`${table.packageCount}
        >= 0`,
        ),
    ],
);

export const repoPublicationFiles = pgTable(
    "repo_publication_files",
    {
        publicationId: uuid("publication_id")
            .notNull()
            .references(() => repoPublications.id, { onDelete: "cascade" }),
        logicalPath: text("logical_path").notNull(),
        objectKey: text("object_key").notNull(),
        sha256: text("sha256").notNull(),
        size: bigint("size", { mode: "number" }).notNull(),
        contentType: text("content_type").notNull(),
        isImmutable: boolean("is_immutable").default(true).notNull(),
    },
    (table) => [
        primaryKey({ columns: [table.publicationId, table.logicalPath] }),
        index("repo_publication_files_sha_idx").on(table.publicationId, table.sha256),
        check(
            "repo_publication_files_sha256",
            sql`${table.sha256}
        ~ '^[0-9a-f]{64}$'`,
        ),
        check(
            "repo_publication_files_size_nonnegative",
            sql`${table.size}
        >= 0`,
        ),
    ],
);

export const channelRepoPointers = pgTable(
    "channel_repo_pointers",
    {
        channelId: uuid("channel_id")
            .notNull()
            .references(() => channels.id, { onDelete: "cascade" }),
        format: repoFormat("format").notNull(),
        repoArchKey: text("repo_arch_key").notNull(),
        publicationId: uuid("publication_id")
            .notNull()
            .references(() => repoPublications.id, { onDelete: "restrict" }),
        revision: integer("revision").default(1).notNull(),
        updatedAt: timestampColumn("updated_at").defaultNow().notNull(),
    },
    (table) => [
        primaryKey({ columns: [table.channelId, table.format, table.repoArchKey] }),
        index("channel_repo_pointers_publication_idx").on(table.publicationId),
        check(
            "channel_repo_pointers_arch_key",
            sql`(${table.format} = 'apt' AND ${table.repoArchKey} = '__all__')
                OR (
                ${table.format}
                =
                'rpm'
                AND
                ${table.repoArchKey}
                IN
                (
                'x86_64'
                ,
                'aarch64'
                )
                )`,
        ),
        check(
            "channel_repo_pointers_revision_positive",
            sql`${table.revision}
        > 0`,
        ),
    ],
);

export type ProjectRepoConfig = typeof projectRepoConfigs.$inferSelect;
export type RepoPackage = typeof repoPackages.$inferSelect;
export type ChannelRepoMembership = typeof channelRepoMemberships.$inferSelect;
export type RepoPublication = typeof repoPublications.$inferSelect;
export type RepoPublicationFile = typeof repoPublicationFiles.$inferSelect;
export type ChannelRepoPointer = typeof channelRepoPointers.$inferSelect;
