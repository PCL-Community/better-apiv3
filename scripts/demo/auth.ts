import { getDb } from "@/infrastructure/db";
import * as schema from "@/infrastructure/db/schema";
import { getEnv } from "@/infrastructure/env";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { testUtils } from "better-auth/plugins";
import { SESSION_COOKIE_PREFIX } from "./browser-settings";
import { requireDemo } from "./guard";

function createAuth() {
    const { origin } = requireDemo();
    return betterAuth({
        appName: "better-apiv3 demo",
        baseURL: origin,
        secret: getEnv().BETTER_AUTH_SECRET,
        database: drizzleAdapter(getDb(), { provider: "pg", schema }),
        plugins: [testUtils()],
        session: { expiresIn: 1800, updateAge: 300 },
        advanced: { cookiePrefix: SESSION_COOKIE_PREFIX, useSecureCookies: false },
        trustedOrigins: [origin],
        telemetry: { enabled: false },
    });
}

let instance: ReturnType<typeof createAuth> | undefined;

export function getAuth() {
    return (
        instance ??= createAuth()
    );
}
