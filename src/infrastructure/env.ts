import { config } from "dotenv";
import { z } from "zod";

if (process.env.NODE_ENV !== "production") {
    config({ path: ".env.local", quiet: true });
}

const optionalString = () =>
    z.preprocess(
        (value) => (
            typeof value === "string" && value.trim() === ""
                ? undefined
                : value
        ),
        z.string().min(1).optional(),
    );

const optionalBoolean = () =>
    z.preprocess(
        (value) => (
            typeof value === "string" && value.trim() === ""
                ? undefined
                : value
        ),
        z
            .enum(["true", "false"])
            .optional()
            .transform((value) => (
                value === undefined
                    ? undefined
                    : value === "true"
            )),
    );

const envSchema = z.object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    APP_ORIGIN: z.url().transform((value) => value.replace(/\/+$/, "")),
    BETTER_AUTH_URL: z.url().transform((value) => value.replace(/\/+$/, "")),
    BETTER_AUTH_SECRET: z.string().min(32),

    DATABASE_URL: z.string().min(1),
    TEST_DATABASE_URL: optionalString(),
    DB_POOL_MAX: z.coerce.number().int().positive().max(200).default(20),
    DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().positive().max(120_000).default(10_000),

    REDIS_URL: optionalString(),

    S3_ENDPOINT: optionalString(),
    S3_PUBLIC_ENDPOINT: optionalString(),
    S3_PUBLIC_BASE_URL: optionalString(),
    S3_REGION: optionalString(),
    S3_BUCKET: optionalString(),
    S3_STAGING_BUCKET: optionalString(),
    S3_ACCESS_KEY_ID: optionalString(),
    S3_SECRET_ACCESS_KEY: optionalString(),
    S3_FORCE_PATH_STYLE: optionalBoolean(),
    S3_CONDITIONAL_WRITE: optionalBoolean().transform((value) => value ?? false),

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
    SQV_PATH: z.string().min(1).default("sqv"),
    DPKG_DEB_PATH: z.string().min(1).default("dpkg-deb"),
    RPM_PATH: z.string().min(1).default("rpm"),
    RPMKEYS_PATH: z.string().min(1).default("rpmkeys"),
    CREATEREPO_C_PATH: z.string().min(1).default("createrepo_c"),
    XZ_PATH: z.string().min(1).default("xz"),
    DELTA_MAX_FILE_BYTES: z.coerce.number().int().positive().default(256 * 1024 * 1024),
    MANIFEST_EXPIRY_DAYS: z.coerce.number().int().positive().max(365).default(30),

    MIRROR_CREDENTIAL_KEY: z.preprocess(
        (value) => (
            typeof value === "string" && value.trim() === ""
                ? undefined
                : value
        ),
        z.string().min(32).optional(),
    ),
    MIRROR_VERIFY_READBACK: optionalBoolean().transform((value) => value ?? true),
    MIRROR_READBACK_MAX_BYTES: z.coerce.number().int().positive().default(64 * 1024 * 1024),
    MIRROR_MAX_RETRIES: z.coerce.number().int().positive().max(20).default(5),

    RATE_LIMIT_ENABLED: optionalBoolean(),
    RATE_LIMIT_PUBLIC_RPM: z.coerce.number().int().positive().default(300),
    RATE_LIMIT_ADMIN_WRITE_RPM: z.coerce.number().int().positive().default(120),
    RATE_LIMIT_UPLOAD_SESSION_RPM: z.coerce.number().int().positive().default(30),
    SSE_MAX_GLOBAL_CONNECTIONS: z.coerce.number().int().positive().default(200),
    SSE_MAX_USER_CONNECTIONS: z.coerce.number().int().positive().default(5),
    PUBLIC_CACHE_STALE_GRACE_SECONDS: z.coerce.number().int().min(0).max(3_600).default(300),
    INTERNAL_METRICS_TOKEN: z.preprocess(
        (value) => (
            typeof value === "string" && value.trim() === ""
                ? undefined
                : value
        ),
        z.string().min(16).optional(),
    ),

    GITHUB_CLIENT_ID: z.string().min(1),
    GITHUB_CLIENT_SECRET: z.string().min(1),
    BOOTSTRAP_OWNER_GITHUB_ID: z.preprocess(
        (value) => (
            typeof value === "string" && value.trim() === ""
                ? undefined
                : value
        ),
        z.string().regex(/^\d+$/, "must be a numeric GitHub ID").optional(),
    ),
    LOGIN_ALLOWED_GITHUB_IDS: optionalString(),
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
