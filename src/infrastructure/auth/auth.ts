import { getDb } from "@/infrastructure/db";
import * as schema from "@/infrastructure/db/schema";
import { getEnv } from "@/infrastructure/config";
import { getLogger } from "@/infrastructure/http/logger";
import { SESSION_COOKIE_PREFIX } from "@/lib/browser-settings";
import { getMetrics } from "@/infrastructure/metrics";
import { type AuditInput, recordAuditSafe } from "@/modules/audit/service";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError } from "better-auth/api";
import { decryptOAuthToken } from "better-auth/oauth2";

import { checkLoginEligibility } from "./eligibility";
import { GitHubApiError } from "./github";

function requestIdFromContext(ctx: { headers?: Headers } | null): string | null {
    return ctx?.headers?.get("x-request-id") ?? null;
}

const denied = new Map<string, number>();

async function recordDenial(db: ReturnType<typeof getDb>, event: AuditInput) {
    getMetrics().authDecisionsTotal.inc({ outcome: "denied" });
    const key = JSON.stringify([event.actorUserId, event.metadata?.reason]);
    const now = Date.now();
    if ((denied.get(key) ?? 0) > now) {
        return;
    }
    denied.delete(key);
    if (denied.size >= 2048) {
        denied.delete(denied.keys().next().value!);
    }
    denied.set(key, now + 60000);
    await recordAuditSafe(db, event);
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
            ipAddress: { ipAddressHeaders: ["x-apiv3-client-ip"] },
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
                            await recordDenial(db, {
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
                                await recordDenial(db, {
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
                                await recordDenial(db, {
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
                        getMetrics().authDecisionsTotal.inc({ outcome: "success" });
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

const instances = new WeakMap<ReturnType<typeof getDb>, ReturnType<typeof createAuth>>();
export function getAuth(): ReturnType<typeof createAuth> {
    const db = getDb();
    let auth = instances.get(db);
    if (!auth) {
        auth = createAuth();
        instances.set(db, auth);
    }
    return auth;
}
