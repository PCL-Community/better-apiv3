import type { AuthSession } from "@/infrastructure/auth/types";
import { createAdminApp } from "@/server/admin-app";

export function makeSession(input: {
    userId: string;
    name?: string;
    email?: string;
    createdAt?: Date;
}): AuthSession {
    const now = new Date();
    return {
        session: {
            id: `session_${input.userId}`,
            token: `token_${input.userId}`,
            userId: input.userId,
            expiresAt: new Date(now.getTime() + 30 * 60 * 1000),
            createdAt: input.createdAt ?? now,
            updatedAt: now,
            ipAddress: null,
            userAgent: null,
        },
        user: {
            id: input.userId,
            name: input.name ?? input.userId,
            email: input.email ?? `${input.userId}@example.com`,
            emailVerified: true,
            image: null,
            createdAt: now,
            updatedAt: now,
        },
    };
}

export function createTestAdminApp(session: AuthSession | null) {
    return createAdminApp({
        getSession: async () => session,
    });
}

export const jsonHeaders = {
    "content-type": "application/json",
    origin: "http://localhost:3000",
};
