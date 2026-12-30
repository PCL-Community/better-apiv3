import { loadLocalEnvironment } from "./env";
import { loadConfig } from "./loader";
import type { Service } from "./schema";

loadLocalEnvironment();

const shared = globalThis as typeof globalThis & {
    __betterApiv3Config?: ReturnType<typeof loadConfig>;
};

export function initializeConfig(service: Service) {
    if (shared.__betterApiv3Config && shared.__betterApiv3Config.service !== service) {
        throw new Error(
            `Configuration already initialized for ${shared.__betterApiv3Config.service}`,
        );
    }
    return (shared.__betterApiv3Config ??= loadConfig(service, process.env));
}

export function getConfig() {
    return (shared.__betterApiv3Config ?? initializeConfig("web")).config;
}

export function getEnv() {
    return (shared.__betterApiv3Config ?? initializeConfig("web")).env;
}

export function isProduction(): boolean {
    return getEnv().NODE_ENV === "production";
}

export function getTestDatabaseUrl(): string {
    const env = getEnv();
    if (env.NODE_ENV === "production") {
        throw new Error("Refusing to resolve test database URL when NODE_ENV=production");
    }
    if (!env.TEST_DATABASE_URL) {
        throw new Error(
            "TEST_DATABASE_URL must be explicitly set (refusing to fall back to DATABASE_URL)",
        );
    }
    const parsed = new URL(env.TEST_DATABASE_URL);
    const dbName = parsed.pathname.replace(/^\/+/, "");
    if (!/(^|[_-])test($|[_-])/i.test(dbName)) {
        throw new Error(
            `Refusing to use TEST_DATABASE_URL database "${dbName}": database name must contain "test"`,
        );
    }
    return env.TEST_DATABASE_URL;
}
