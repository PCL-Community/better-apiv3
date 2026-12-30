import pino, { type Logger } from "pino";

import { getConfig, getEnv, isProduction } from "../config";

const globalForLogger = globalThis as typeof globalThis & {
    __betterApiv3Logger?: Logger;
};

export function createLogger(): Logger {
    const env = getEnv();
    const level = env.NODE_ENV === "test" ? "silent" : getConfig().logging.level;

    return pino({
        level,
        redact: {
            paths: [
                "req.headers.authorization",
                "req.headers.cookie",
                "res.headers.set-cookie",
                "headers.authorization",
                "headers.cookie",
                "headers['x-apiv3-step-up']",
                "headers['x-artifact-metadata']",
                "req.headers['x-apiv3-step-up']",
                "req.headers['x-artifact-metadata']",
                "req.url",
                "err.query",
                "err.params",
                "err.cause.params",
                "req.body",
                "query",
                "body",
                "passkey",
                "session.token",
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
        ...(isProduction()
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
              }),
    });
}

export function getLogger(): Logger {
    if (!globalForLogger.__betterApiv3Logger) {
        globalForLogger.__betterApiv3Logger = createLogger();
    }
    return globalForLogger.__betterApiv3Logger;
}
