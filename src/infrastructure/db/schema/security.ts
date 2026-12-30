import { bigint, index, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { session, user } from "./auth";

const userId = () =>
    text("user_id")
        .notNull()
        .references(() => user.id, { onDelete: "cascade" });
const expiresAt = () => timestamp("expires_at", { withTimezone: true }).notNull();

export const passkeys = pgTable(
    "passkeys",
    {
        id: uuid("id").defaultRandom().primaryKey(),
        userId: userId(),
        label: text("label").notNull(),
        credentialId: text("credential_id").unique().notNull(),
        publicKey: text("public_key").notNull(),
        counter: bigint("counter", { mode: "number" }).notNull(),
        createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
        usedAt: timestamp("used_at", { withTimezone: true }),
    },
    (table) => [index("passkeys_user_idx").on(table.userId)],
);

export const passkeyEnrollments = pgTable("passkey_enrollments", {
    userId: userId().primaryKey(),
    codeHash: text("code_hash").notNull(),
    expiresAt: expiresAt(),
});

export const passkeyChallenges = pgTable(
    "passkey_challenges",
    {
        sessionId: text("session_id")
            .notNull()
            .references(() => session.id, { onDelete: "cascade" }),
        purpose: text("purpose").notNull(),
        challenge: text("challenge").notNull(),
        binding: text("binding").notNull(),
        expiresAt: expiresAt(),
    },
    (table) => [primaryKey({ columns: [table.sessionId, table.purpose] })],
);
