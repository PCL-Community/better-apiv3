import { getDb } from "@/infrastructure/db";
import { session as sessionTable } from "@/infrastructure/db/schema";
import { eq } from "drizzle-orm";

import type { AuthSession } from "./types";

export const IDLE_SESSION_SECONDS = 30 * 60;
export const ABSOLUTE_SESSION_MS = 12 * 60 * 60 * 1000;

export function isSessionAbsoluteExpired(session: { createdAt: Date | string }): boolean {
    const createdAt =
        session.createdAt instanceof Date
            ? session.createdAt
            : new Date(session.createdAt);
    return Date.now() - createdAt.getTime() > ABSOLUTE_SESSION_MS;
}

export async function deleteSessionById(sessionId: string): Promise<void> {
    await getDb().delete(sessionTable).where(eq(sessionTable.id, sessionId));
}

export async function deleteSessionsForUser(userId: string): Promise<void> {
    await getDb().delete(sessionTable).where(eq(sessionTable.userId, userId));
}

export type SessionReader = {
    api: {
        getSession: (options: { headers: Headers }) => Promise<AuthSession | null>;
    };
};

export async function resolveSession(
    auth: SessionReader,
    headers: Headers,
): Promise<AuthSession | null> {
    const session = await auth.api.getSession({ headers });
    if (!session) {
        return null;
    }

    if (isSessionAbsoluteExpired(session.session)) {
        await deleteSessionById(session.session.id);
        return null;
    }

    return session;
}
