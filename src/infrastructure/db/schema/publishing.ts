import { sql } from "drizzle-orm";
import {
    type AnyPgColumn,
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
import {
    deploymentKindValues,
    preparationKindValues,
    preparationStateValues,
    publicationKindValues,
    publicationSourceValues,
    publicationStateValues,
    signingKeyStateValues,
    signingKeyUsageValues,
} from "./enums";
import { channels, projects, projectTargets } from "./projects";
import { releases } from "./releases";

const timestampColumn = (name: string) => timestamp(name, { withTimezone: true });

export const preparationKind = pgEnum("preparation_kind", preparationKindValues);
export const preparationState = pgEnum("preparation_state", preparationStateValues);
export const publicationKind = pgEnum("publication_kind", publicationKindValues);
export const publicationState = pgEnum("publication_state", publicationStateValues);
export const publicationSource = pgEnum("publication_source", publicationSourceValues);
export const deploymentKind = pgEnum("deployment_kind", deploymentKindValues);
export const signingKeyState = pgEnum("signing_key_state", signingKeyStateValues);
export const signingKeyUsage = pgEnum("signing_key_usage", signingKeyUsageValues);

const sha256Check = (column: AnyPgColumn) =>
    sql`${column}
    ~ '^[0-9a-f]{64}$'`;

function foreignKeyProjects(
    table: { organizationId: AnyPgColumn; projectId: AnyPgColumn },
    name: string,
) {
    return foreignKey({
        columns: [table.organizationId, table.projectId],
        foreignColumns: [projects.organizationId, projects.id],
        name,
    }).onDelete("cascade");
}

function foreignKeyChannels(
    table: { organizationId: AnyPgColumn; channelId: AnyPgColumn },
    name: string,
) {
    return foreignKey({
        columns: [table.organizationId, table.channelId],
        foreignColumns: [channels.organizationId, channels.id],
        name,
    }).onDelete("cascade");
}

export const signingKeys = pgTable(
    "signing_keys",
    {
        id: uuid("id").defaultRandom().primaryKey(),
        organizationId: uuid("organization_id").notNull(),
        projectId: uuid("project_id").notNull(),
        usage: signingKeyUsage("usage").default("manifest").notNull(),
        scheme: text("scheme").notNull(),
        keyId: text("key_id").notNull(),
        publicKeyDer: text("public_key_der").notNull(),
        publicKeyArmor: text("public_key_armor"),
        fingerprint: text("fingerprint").notNull(),
        state: signingKeyState("state").default("active").notNull(),
        validFrom: timestampColumn("valid_from").defaultNow().notNull(),
        validTo: timestampColumn("valid_to"),
        revokedAt: timestampColumn("revoked_at"),
        createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
        createdAt: timestampColumn("created_at").defaultNow().notNull(),
        updatedAt: timestampColumn("updated_at")
            .defaultNow()
            .$onUpdate(() => new Date())
            .notNull(),
    },
    (table) => [
        uniqueIndex("signing_keys_project_usage_scheme_key_idx").on(
            table.projectId,
            table.usage,
            table.scheme,
            table.keyId,
        ),
        index("signing_keys_project_state_idx").on(table.projectId, table.usage, table.state),
        foreignKeyProjects(table, "signing_keys_project_fk"),
        check(
            "signing_keys_usage_scheme_shape",
            sql`(
                    ${table.usage} IN ('manifest', 'sparkle_feed')
                    AND ${table.scheme} IN ('ml-dsa-87', 'rsa-4096')
                    AND ${table.keyId} ~ '^[0-9a-f]{64}$'
                    AND ${table.fingerprint} ~ '^[0-9a-f]{64}$'
                    AND ${table.publicKeyArmor} IS NULL)
                OR (
                ${table.usage}
                IN
                (
                'apt_repo'
                ,
                'rpm_repo'
                ,
                'rpm_package'
                )
                AND
                ${table.scheme}
                IN
                (
                'openpgp-rsa4096'
                ,
                'openpgp-pqc-mldsa87'
                )
                AND
                ${table.keyId}
                ~
                '^(?:[0-9a-f]{40}|[0-9a-f]{64})$'
                AND
                ${table.fingerprint}
                =
                ${table.keyId}
                AND
                ${table.publicKeyArmor}
                IS
                NOT
                NULL
                )`,
        ),
        check(
            "signing_keys_state",
            sql`${table.state}
            IN ('active', 'retired', 'revoked')`,
        ),
    ],
);

export const releasePreparations = pgTable(
    "release_preparations",
    {
        id: uuid("id").defaultRandom().primaryKey(),
        organizationId: uuid("organization_id").notNull(),
        projectId: uuid("project_id").notNull(),
        releaseId: uuid("release_id").references(() => releases.id, { onDelete: "cascade" }),
        channelId: uuid("channel_id")
            .notNull()
            .references(() => channels.id, { onDelete: "cascade" }),
        kind: preparationKind("kind").default("release").notNull(),
        deploymentId: uuid("deployment_id").notNull(),
        deploymentSequence: integer("deployment_sequence").notNull(),
        channelRevision: integer("channel_revision").notNull(),
        pauseOfDeploymentId: uuid("pause_of_deployment_id"),
        state: preparationState("state").default("processing").notNull(),
        targetCount: integer("target_count").default(0).notNull(),
        readyCount: integer("ready_count").default(0).notNull(),
        errorCode: text("error_code"),
        errorMessage: text("error_message"),
        createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
        createdAt: timestampColumn("created_at").defaultNow().notNull(),
        updatedAt: timestampColumn("updated_at")
            .defaultNow()
            .$onUpdate(() => new Date())
            .notNull(),
    },
    (table) => [
        uniqueIndex("release_preparations_channel_sequence_idx").on(
            table.channelId,
            table.deploymentSequence,
        ),
        uniqueIndex("release_preparations_release_channel_idx")
            .on(table.releaseId, table.channelId)
            .where(sql`${table.releaseId}
            IS NOT NULL AND
            ${table.state}
            <>
            'deployed'`),
        index("release_preparations_project_state_idx").on(table.projectId, table.state),
        index("release_preparations_channel_created_idx").on(table.channelId, table.createdAt),
        foreignKeyProjects(table, "release_preparations_project_fk"),
        foreignKeyChannels(table, "release_preparations_channel_fk"),
        check("release_preparations_sequence_positive", sql`${table.deploymentSequence}
        > 0`),
        check("release_preparations_channel_revision_nonnegative", sql`${table.channelRevision}
        >= 0`),
        check("release_preparations_target_count_nonnegative", sql`${table.targetCount}
        >= 0`),
        check("release_preparations_ready_count_nonnegative", sql`${table.readyCount}
        >= 0`),
    ],
);

export const deployments = pgTable(
    "deployments",
    {
        id: uuid("id").primaryKey(),
        organizationId: uuid("organization_id").notNull(),
        projectId: uuid("project_id").notNull(),
        channelId: uuid("channel_id")
            .notNull()
            .references(() => channels.id, { onDelete: "cascade" }),
        releaseId: uuid("release_id").references(() => releases.id, { onDelete: "no action" }),
        preparationId: uuid("preparation_id")
            .notNull()
            .references(() => releasePreparations.id, { onDelete: "no action" }),
        kind: deploymentKind("kind").default("release").notNull(),
        sequence: integer("sequence").notNull(),
        createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
        createdAt: timestampColumn("created_at").defaultNow().notNull(),
    },
    (table) => [
        uniqueIndex("deployments_channel_sequence_idx").on(table.channelId, table.sequence),
        uniqueIndex("deployments_preparation_idx").on(table.preparationId),
        uniqueIndex("deployments_channel_release_idx")
            .on(table.channelId, table.releaseId)
            .where(sql`${table.releaseId}
            IS NOT NULL`),
        index("deployments_project_created_idx").on(table.projectId, table.createdAt, table.id),
        index("deployments_release_idx").on(table.releaseId),
        foreignKeyProjects(table, "deployments_project_fk"),
        foreignKeyChannels(table, "deployments_channel_fk"),
        check("deployments_sequence_positive", sql`${table.sequence}
        > 0`),
        check(
            "deployments_release_shape",
            sql`(${table.kind} = 'pause' AND ${table.releaseId} IS NULL)
                OR (
                ${table.kind}
                =
                'release'
                AND
                ${table.releaseId}
                IS
                NOT
                NULL
                )`,
        ),
    ],
);

export const manifestPublications = pgTable(
    "manifest_publications",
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
        releaseId: uuid("release_id").references(() => releases.id, { onDelete: "set null" }),
        preparationId: uuid("preparation_id")
            .notNull()
            .references(() => releasePreparations.id, { onDelete: "cascade" }),
        deploymentId: uuid("deployment_id").references(() => deployments.id, {
            onDelete: "set null",
        }),
        kind: publicationKind("kind").default("release").notNull(),
        schemaVersion: integer("schema_version").default(1).notNull(),
        publicationSequence: integer("publication_sequence").notNull(),
        objectKey: text("object_key").notNull(),
        sha256: text("sha256").notNull(),
        signaturePolicySnapshot: jsonb("signature_policy_snapshot")
            .$type<Record<string, unknown>>()
            .notNull(),
        expiresAt: timestampColumn("expires_at").notNull(),
        state: publicationState("state").default("awaiting_signature").notNull(),
        source: publicationSource("source").default("prepared").notNull(),
        renewedFromId: uuid("renewed_from_id").references(
            (): AnyPgColumn => manifestPublications.id,
            { onDelete: "set null" },
        ),
        createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
        createdAt: timestampColumn("created_at").defaultNow().notNull(),
        verifiedAt: timestampColumn("verified_at"),
        publishedAt: timestampColumn("published_at"),
    },
    (table) => [
        uniqueIndex("manifest_publications_sequence_idx").on(
            table.channelId,
            table.targetId,
            table.publicationSequence,
        ),
        index("manifest_publications_sha_idx").on(table.sha256),
        index("manifest_publications_project_state_idx").on(table.projectId, table.state),
        index("manifest_publications_preparation_idx").on(table.preparationId),
        index("manifest_publications_deployment_idx").on(table.deploymentId),
        index("manifest_publications_expires_idx").on(table.state, table.expiresAt),
        foreignKeyProjects(table, "manifest_publications_project_fk"),
        foreignKeyChannels(table, "manifest_publications_channel_fk"),
        check("manifest_publications_sequence_positive", sql`${table.publicationSequence}
        > 0`),
        check("manifest_publications_schema_version", sql`${table.schemaVersion}
        = 1`),
        check("manifest_publications_sha256", sha256Check(table.sha256)),
    ],
);

export const channelManifestPointers = pgTable(
    "channel_manifest_pointers",
    {
        channelId: uuid("channel_id")
            .notNull()
            .references(() => channels.id, { onDelete: "cascade" }),
        targetId: uuid("target_id")
            .notNull()
            .references(() => projectTargets.id, { onDelete: "cascade" }),
        publicationId: uuid("publication_id")
            .notNull()
            .references(() => manifestPublications.id, { onDelete: "no action" }),
        updatedAt: timestampColumn("updated_at").defaultNow().notNull(),
    },
    (table) => [
        primaryKey({ columns: [table.channelId, table.targetId] }),
        index("channel_manifest_pointers_publication_idx").on(table.publicationId),
    ],
);

export const withdrawals = pgTable(
    "withdrawals",
    {
        id: uuid("id").defaultRandom().primaryKey(),
        organizationId: uuid("organization_id").notNull(),
        projectId: uuid("project_id").notNull(),
        channelId: uuid("channel_id")
            .notNull()
            .references(() => channels.id, { onDelete: "cascade" }),
        deploymentId: uuid("deployment_id")
            .notNull()
            .references(() => deployments.id, { onDelete: "cascade" }),
        replacementDeploymentId: uuid("replacement_deployment_id").references(
            (): AnyPgColumn => deployments.id,
            { onDelete: "cascade" },
        ),
        pausePreparationId: uuid("pause_preparation_id").references(
            () => releasePreparations.id,
            { onDelete: "cascade" },
        ),
        reason: text("reason").notNull(),
        createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
        createdAt: timestampColumn("created_at").defaultNow().notNull(),
    },
    (table) => [
        index("withdrawals_channel_created_idx").on(table.channelId, table.createdAt),
        foreignKeyProjects(table, "withdrawals_project_fk"),
        foreignKeyChannels(table, "withdrawals_channel_fk"),
        check(
            "withdrawals_target",
            sql`${table.replacementDeploymentId}
            IS NOT NULL OR
            ${table.pausePreparationId}
            IS
            NOT
            NULL`,
        ),
    ],
);

export const objectSignatures = pgTable(
    "object_signatures",
    {
        id: uuid("id").defaultRandom().primaryKey(),
        organizationId: uuid("organization_id").notNull(),
        projectId: uuid("project_id").notNull(),
        publicationId: uuid("publication_id")
            .notNull()
            .references(() => manifestPublications.id, { onDelete: "cascade" }),
        scheme: text("scheme").notNull(),
        keyId: text("key_id").notNull(),
        signatureBase64: text("signature_base64").notNull(),
        verifiedAt: timestampColumn("verified_at").defaultNow().notNull(),
        createdAt: timestampColumn("created_at").defaultNow().notNull(),
    },
    (table) => [
        uniqueIndex("object_signatures_publication_scheme_key_idx").on(
            table.publicationId,
            table.scheme,
            table.keyId,
        ),
        foreignKeyProjects(table, "object_signatures_project_fk"),
        check("object_signatures_scheme", sql`${table.scheme}
        IN ('ml-dsa-87', 'rsa-4096')`),
        check("object_signatures_key_id_format", sha256Check(table.keyId)),
    ],
);

export const releaseNotes = pgTable(
    "release_notes",
    {
        releaseId: uuid("release_id")
            .notNull()
            .references(() => releases.id, { onDelete: "cascade" }),
        locale: text("locale").notNull(),
        notesMarkdown: text("notes_markdown").notNull(),
        updatedBy: text("updated_by").references(() => user.id, { onDelete: "set null" }),
        createdAt: timestampColumn("created_at").defaultNow().notNull(),
        updatedAt: timestampColumn("updated_at")
            .defaultNow()
            .$onUpdate(() => new Date())
            .notNull(),
    },
    (table) => [
        primaryKey({ columns: [table.releaseId, table.locale] }),
    ],
);

export type SigningKey = typeof signingKeys.$inferSelect;
export type ReleasePreparation = typeof releasePreparations.$inferSelect;
export type Deployment = typeof deployments.$inferSelect;
export type ManifestPublication = typeof manifestPublications.$inferSelect;
export type ChannelManifestPointer = typeof channelManifestPointers.$inferSelect;
export type Withdrawal = typeof withdrawals.$inferSelect;
export type ObjectSignature = typeof objectSignatures.$inferSelect;
export type ReleaseNote = typeof releaseNotes.$inferSelect;
