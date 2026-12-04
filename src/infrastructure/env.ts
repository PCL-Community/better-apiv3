import { config } from "dotenv";
import { z } from "zod";

if (process.env.NODE_ENV !== "production") {
    config({ path: ".env.local", quiet: true });
}

const envSchema = z.object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    APP_ORIGIN: z.url().transform((value) => value.replace(/\/+$/, "")),
    BETTER_AUTH_URL: z.url().transform((value) => value.replace(/\/+$/, "")),
    BETTER_AUTH_SECRET: z.string().min(32),

    DATABASE_URL: z.string().min(1),
    TEST_DATABASE_URL: z.string().min(1).optional(),

    REDIS_URL: z.string().min(1).optional(),

    S3_ENDPOINT: z.string().min(1).optional(),
    S3_REGION: z.string().min(1).optional(),
    S3_BUCKET: z.string().min(1).optional(),
    S3_ACCESS_KEY_ID: z.string().min(1).optional(),
    S3_SECRET_ACCESS_KEY: z.string().min(1).optional(),
    S3_FORCE_PATH_STYLE: z
        .enum(["true", "false"])
        .optional()
        .transform((value) => value === "true"),

    GITHUB_CLIENT_ID: z.string().min(1),
    GITHUB_CLIENT_SECRET: z.string().min(1),
    BOOTSTRAP_OWNER_GITHUB_ID: z.string().regex(/^\d+$/, "must be a numeric GitHub ID").optional(),
    LOGIN_ALLOWED_GITHUB_IDS: z.string().optional(),
    LOGIN_RULE_COMBINATOR: z.enum(["any", "all"]).default("any"),

    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
});

export type Env = z.infer<typeof envSchema>;

let cached: Env | undefined;

export function getEnv(): Env {
    if (!cached) {
        const parsed = envSchema.safeParse(process.env);
        if (!parsed.success) {
            const details = parsed.error.issues
                .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
                .join("\n");
            throw new Error(`Invalid environment configuration:\n${details}`);
        }
        cached = parsed.data;
    }
    return cached;
}

export function isProduction(): boolean {
    return getEnv().NODE_ENV === "production";
}

export function getTestDatabaseUrl(): string {
    const env = getEnv();
    return env.TEST_DATABASE_URL ?? env.DATABASE_URL;
}
