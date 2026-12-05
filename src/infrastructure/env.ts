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
    DB_POOL_MAX: z.coerce.number().int().positive().max(200).default(20),
    DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().positive().max(120_000).default(10_000),

    REDIS_URL: z.string().min(1).optional(),

    S3_ENDPOINT: z.string().min(1).optional(),
    S3_PUBLIC_ENDPOINT: z.string().min(1).optional(),
    S3_PUBLIC_BASE_URL: z.string().min(1).optional(),
    S3_REGION: z.string().min(1).optional(),
    S3_BUCKET: z.string().min(1).optional(),
    S3_STAGING_BUCKET: z.string().min(1).optional(),
    S3_ACCESS_KEY_ID: z.string().min(1).optional(),
    S3_SECRET_ACCESS_KEY: z.string().min(1).optional(),
    S3_FORCE_PATH_STYLE: z
        .enum(["true", "false"])
        .optional()
        .transform((value) => value === "true"),
    S3_CONDITIONAL_WRITE: z
        .enum(["true", "false"])
        .optional()
        .transform((value) => value === "true"),

    UPLOAD_MODE: z.enum(["presigned", "server"]).default("presigned"),
    UPLOAD_SESSION_TTL_SECONDS: z.coerce.number().int().positive().default(86_400),
    UPLOAD_URL_TTL_SECONDS: z.coerce.number().int().positive().default(7_200),
    UPLOAD_MAX_BYTES: z.coerce.number().int().positive().default(2 * 1024 * 1024 * 1024),
    UPLOAD_PART_SIZE_BYTES: z.coerce.number().int().min(5 * 1024 * 1024).default(32 * 1024 * 1024),
    UPLOAD_MAX_ACTIVE_SESSIONS_PER_PROJECT: z.coerce.number().int().positive().default(20),
    PROJECT_MAX_STORAGE_BYTES: z.coerce.number().int().positive().default(20 * 1024 * 1024 * 1024),

    WORKER_CONCURRENCY: z.coerce.number().int().positive().default(1),
    WORKER_METRICS_PORT: z.coerce.number().int().min(0).max(65_535).default(0),
    JOB_LEASE_SECONDS: z.coerce.number().int().positive().default(60),
    JOB_MAX_ATTEMPTS: z.coerce.number().int().positive().default(3),
    BSDIFF_PATH: z.string().min(1).default("bsdiff"),
    BSPATCH_PATH: z.string().min(1).default("bspatch"),
    DELTA_MAX_FILE_BYTES: z.coerce.number().int().positive().default(256 * 1024 * 1024),
    MANIFEST_EXPIRY_DAYS: z.coerce.number().int().positive().max(365).default(30),
    ENABLE_COMPAT_PROJECTION: z
        .enum(["true", "false"])
        .optional()
        .transform((value) => value === "true"),

    MIRROR_CREDENTIAL_KEY: z.string().min(32).optional(),
    MIRROR_VERIFY_READBACK: z
        .enum(["true", "false"])
        .optional()
        .transform((value) => value !== "false"),
    MIRROR_READBACK_MAX_BYTES: z.coerce.number().int().positive().default(64 * 1024 * 1024),
    MIRROR_MAX_RETRIES: z.coerce.number().int().positive().max(20).default(5),

    RATE_LIMIT_ENABLED: z
        .enum(["true", "false"])
        .optional()
        .transform((value) => (
            value === undefined
                ? undefined
                : value === "true"
        )),
    RATE_LIMIT_PUBLIC_RPM: z.coerce.number().int().positive().default(300),
    RATE_LIMIT_ADMIN_WRITE_RPM: z.coerce.number().int().positive().default(120),
    RATE_LIMIT_UPLOAD_SESSION_RPM: z.coerce.number().int().positive().default(30),
    SSE_MAX_GLOBAL_CONNECTIONS: z.coerce.number().int().positive().default(200),
    SSE_MAX_USER_CONNECTIONS: z.coerce.number().int().positive().default(5),
    PUBLIC_CACHE_STALE_GRACE_SECONDS: z.coerce.number().int().min(0).max(3_600).default(300),
    INTERNAL_METRICS_TOKEN: z.string().min(16).optional(),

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
