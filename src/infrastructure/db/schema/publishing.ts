import { sql } from "drizzle-orm";
import {
    type AnyPgColumn,
    check,
    foreignKey,
    index,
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
    publicationKindValues,
    publicationStateValues,
    signingKeyStateValues,
    signingKeyUsageValues,
} from "./enums";
import { projects } from "./projects";
import { releases } from "./releases";

const timestampColumn = (name: string) => timestamp(name, { withTimezone: true });

export const publicationKind = pgEnum("publication_kind", publicationKindValues);
export const publicationState = pgEnum("publication_state", publicationStateValues);
export const signingKeyState = pgEnum("signing_key_state", signingKeyStateValues);
export const signingKeyUsage = pgEnum("signing_key_usage", signingKeyUsageValues);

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

export const signingKeys = pgTable(
    "signing_keys",
    {
        id: uuid("id").defaultRandom().primaryKey(),
        organizationId: uuid("organization_id").notNull(),
        projectId: uuid("project_id").notNull(),
        usage: signingKeyUsage("usage").notNull(),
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
                    ${table.usage} = 'sparkle_feed'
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
export type ReleaseNote = typeof releaseNotes.$inferSelect;
