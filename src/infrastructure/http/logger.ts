import pino, { type Logger } from "pino";

import { getEnv, isProduction } from "../env";

const globalForLogger = globalThis as typeof globalThis & {
    __betterApiv3Logger?: Logger;
};

export function createLogger(): Logger {
    const env = getEnv();
    const level = env.NODE_ENV === "test"
        ? "silent"
        : env.LOG_LEVEL;

    return pino({
        level,
        redact: {
            paths: [
                "req.headers.authorization",
                "req.headers.cookie",
                "res.headers.set-cookie",
                "headers.authorization",
                "headers.cookie",
                "accessToken",
                "access_token",
                "refreshToken",
                "refresh_token",
                "password",
                "secret",
                "privateKey",
                "private_key",
                "token",
                "credentials",
                "endpointCredentialsEncrypted",
                "*.accessToken",
                "*.refreshToken",
                "*.password",
                "*.secret",
                "*.privateKey",
                "*.token",
                "*.credentials",
            ],
            censor: "[redacted]",
        },
        ...(
            isProduction()
                ? {}
                : {
                    transport: {
                        target: "pino-pretty",
                        options: {
                            colorize: true,
                            translateTime: "SYS:standard",
                            ignore: "pid,hostname",
                        },
                    },
                }
        ),
    });
}

export function getLogger(): Logger {
    if (!globalForLogger.__betterApiv3Logger) {
        globalForLogger.__betterApiv3Logger = createLogger();
    }
    return globalForLogger.__betterApiv3Logger;
}
