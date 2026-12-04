import type { AuthSession } from "./types";

export const E2E_USER_ID = "e2e_user";
export const E2E_ORGANIZATION_ID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
export const E2E_PROJECT_ID = "ffffffff-ffff-4fff-8fff-ffffffffffff";

export function isE2EAuthEnabled(): boolean {
    return process.env.E2E_AUTH_BYPASS === "1" && process.env.NODE_ENV !== "production";
}

export function getE2ESession(): AuthSession | null {
    if (!isE2EAuthEnabled()) {
        return null;
    }

    const now = new Date();
    return {
        session: {
            id: "e2e_session",
            token: "e2e_session_token",
            userId: E2E_USER_ID,
            expiresAt: new Date(now.getTime() + 30 * 60 * 1000),
            createdAt: now,
            updatedAt: now,
            ipAddress: null,
            userAgent: "playwright",
        },
        user: {
            id: E2E_USER_ID,
            name: "E2E Owner",
            email: "e2e@example.com",
            emailVerified: true,
            image: null,
            createdAt: now,
            updatedAt: now,
        },
    };
}
