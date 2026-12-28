import { getDb } from "@/infrastructure/db";
import * as schema from "@/infrastructure/db/schema";
import { getEnv } from "@/infrastructure/env";
import { getLogger } from "@/infrastructure/http/logger";
import { SESSION_COOKIE_PREFIX } from "@/lib/browser-settings";
import { recordAuditSafe } from "@/modules/audit/service";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError } from "better-auth/api";
import { decryptOAuthToken } from "better-auth/oauth2";

import { checkLoginEligibility } from "./eligibility";
import { GitHubApiError } from "./github";

function requestIdFromContext(ctx: { headers?: Headers } | null): string | null {
    return ctx?.headers?.get("x-request-id") ?? null;
}

function createAuth() {
    const env = getEnv();
    const db = getDb();

    return betterAuth({
        appName: "better-apiv3",
        baseURL: env.BETTER_AUTH_URL,
        secret: env.BETTER_AUTH_SECRET,
        database: drizzleAdapter(db, {
            provider: "pg",
            schema: {
                user: schema.user,
                session: schema.session,
                account: schema.account,
                verification: schema.verification,
            },
        }),
        emailAndPassword: {
            enabled: false,
        },
        socialProviders: {
            github: {
                clientId: env.GITHUB_CLIENT_ID,
                clientSecret: env.GITHUB_CLIENT_SECRET,
                scope: ["read:org"],
            },
        },
        session: {
            expiresIn: 30 * 60,
            updateAge: 5 * 60,
        },
        account: {
            encryptOAuthTokens: true,
            accountLinking: {
                disableImplicitLinking: true,
            },
        },
        advanced: {
            cookiePrefix: SESSION_COOKIE_PREFIX,
            useSecureCookies: env.NODE_ENV === "production",
            defaultCookieAttributes: {
                httpOnly: true,
                sameSite: "lax",
                path: "/",
            },
        },
        trustedOrigins: [env.APP_ORIGIN],
        onAPIError: {
            errorURL: "/login",
        },
        telemetry: {
            enabled: false,
        },
        databaseHooks: {
            session: {
                create: {
                    before: async (session, ctx) => {
                        if (!ctx) {
                            return;
                        }

                        const accounts = await ctx.context.internalAdapter.findAccounts(
                            session.userId,
                        );
                        const githubAccount = accounts.find(
                            (account) => account.providerId === "github",
                        );
                        const requestId = requestIdFromContext(ctx);

                        if (!githubAccount?.accessToken) {
                            await recordAuditSafe(db, {
                                actorUserId: session.userId,
                                action: "auth.login_denied",
                                targetType: "session",
                                metadata: { reason: "github_account_required" },
                                requestId,
                            });
                            throw new APIError("UNAUTHORIZED", {
                                code: "GITHUB_ACCOUNT_REQUIRED",
                                message: "请使用 GitHub 登录",
                            });
                        }

                        try {
                            const accessToken = await decryptOAuthToken(
                                githubAccount.accessToken,
                                ctx.context,
                            );
                            const result = await checkLoginEligibility({
                                userId: session.userId,
                                githubId: githubAccount.accountId,
                                token: accessToken,
                            });

                            if (!result.allowed) {
                                await recordAuditSafe(db, {
                                    actorUserId: session.userId,
                                    action: "auth.login_denied",
                                    targetType: "session",
                                    metadata: {
                                        githubId: githubAccount.accountId,
                                        githubLogin: result.githubLogin,
                                        reason: result.reason,
                                    },
                                    requestId,
                                });
                                throw new APIError("FORBIDDEN", {
                                    code: "LOGIN_NOT_ELIGIBLE",
                                    message: result.reason ?? "当前账号没有登录权限",
                                });
                            }
                        } catch (error) {
                            if (error instanceof APIError) {
                                throw error;
                            }

                            if (error instanceof GitHubApiError) {
                                await recordAuditSafe(db, {
                                    actorUserId: session.userId,
                                    action: "auth.login_denied",
                                    targetType: "session",
                                    metadata: {
                                        githubId: githubAccount.accountId,
                                        reason: error.code,
                                    },
                                    requestId,
                                });
                                throw new APIError(
                                    error.retryable ? "SERVICE_UNAVAILABLE" : "FORBIDDEN",
                                    {
                                        code: error.code,
                                        message: error.message,
                                    },
                                );
                            }

                            getLogger().error({ err: error }, "login eligibility check failed");
                            throw new APIError("INTERNAL_SERVER_ERROR", {
                                code: "LOGIN_ELIGIBILITY_FAILED",
                                message: "登录校验失败，请稍后重试",
                            });
                        }
                    },
                    after: async (session, ctx) => {
                        await recordAuditSafe(db, {
                            actorUserId: session.userId,
                            action: "auth.login_succeeded",
                            targetType: "session",
                            targetId: session.id,
                            requestId: requestIdFromContext(ctx),
                        });
                    },
                },
            },
        },
    });
}

let authInstance: ReturnType<typeof createAuth> | undefined;

export function getAuth(): ReturnType<typeof createAuth> {
    if (!authInstance) {
        authInstance = createAuth();
    }
    return authInstance;
}
