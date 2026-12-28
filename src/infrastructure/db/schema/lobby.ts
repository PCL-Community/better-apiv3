import { sql } from "drizzle-orm";
import {
    boolean,
    check,
    foreignKey,
    index,
    integer,
    pgTable,
    text,
    timestamp,
    unique,
    uniqueIndex,
    uuid,
} from "drizzle-orm/pg-core";

import { projects } from "./projects";

const timestampColumn = (name: string) => timestamp(name, { withTimezone: true });

export const lobbyServices = pgTable(
    "lobby_services",
    {
        id: uuid("id").defaultRandom().primaryKey(),
        organizationId: uuid("organization_id").notNull(),
        projectId: uuid("project_id").notNull(),
        slug: text("slug").notNull(),
        name: text("name").notNull(),
        critical: boolean("critical").default(false).notNull(),
        maintenance: boolean("maintenance").default(false).notNull(),
        staleAfterSeconds: integer("stale_after_seconds").default(90).notNull(),
        createdAt: timestampColumn("created_at").defaultNow().notNull(),
        updatedAt: timestampColumn("updated_at")
            .defaultNow()
            .$onUpdate(() => new Date())
            .notNull(),
    },
    (table) => [
        uniqueIndex("lobby_services_project_slug_idx").on(table.projectId, table.slug),
        unique("lobby_services_tenant_id_unique").on(
            table.organizationId,
            table.projectId,
            table.id,
        ),
        index("lobby_services_project_idx").on(table.projectId),
        foreignKey({
            columns: [table.organizationId, table.projectId],
            foreignColumns: [projects.organizationId, projects.id],
            name: "lobby_services_project_fk",
        }).onDelete("cascade"),
        check(
            "lobby_services_slug_format",
            sql`${table.slug}
            ~ '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$'`,
        ),
        check(
            "lobby_services_stale_positive",
            sql`${table.staleAfterSeconds}
        > 0`,
        ),
    ],
);

export const serviceCredentials = pgTable(
    "service_credentials",
    {
        id: uuid("id").defaultRandom().primaryKey(),
        organizationId: uuid("organization_id").notNull(),
        projectId: uuid("project_id").notNull(),
        serviceId: uuid("service_id").notNull(),
        tokenHash: text("token_hash").notNull(),
        tokenPrefix: text("token_prefix").notNull(),
        allowedActions: text("allowed_actions")
            .array()
            .default(
                sql`ARRAY
            ['heartbeat']::text[]`,
            )
            .notNull(),
        expiresAt: timestampColumn("expires_at"),
        revokedAt: timestampColumn("revoked_at"),
        lastUsedAt: timestampColumn("last_used_at"),
        createdAt: timestampColumn("created_at").defaultNow().notNull(),
    },
    (table) => [
        uniqueIndex("service_credentials_token_hash_idx").on(table.tokenHash),
        index("service_credentials_service_idx").on(table.serviceId),
        index("service_credentials_project_idx").on(table.projectId),
        foreignKey({
            columns: [table.organizationId, table.projectId, table.serviceId],
            foreignColumns: [
                lobbyServices.organizationId,
                lobbyServices.projectId,
                lobbyServices.id,
            ],
            name: "service_credentials_service_fk",
        }).onDelete("cascade"),
    ],
);

export type LobbyService = typeof lobbyServices.$inferSelect;
export type ServiceCredential = typeof serviceCredentials.$inferSelect;
