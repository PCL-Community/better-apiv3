import { config } from "dotenv";
import { isAbsolute } from "node:path";
import { z } from "zod";

export function loadLocalEnvironment() {
    if (process.env.NODE_ENV !== "production") {
        config({ path: ".env.local", quiet: true });
    }
}

const optional = <T extends z.ZodType>(schema: T) =>
    z.preprocess(
        (value) => (typeof value === "string" && !value.trim() ? undefined : value),
        schema.optional(),
    );
const text = z.string().trim().min(1);
const http = z.url({ protocol: /^https?$/ });
const origin = http
    .refine((value) => {
        if (!URL.canParse(value)) {
            return false;
        }
        const url = new URL(value);
        return url.pathname === "/" && !url.search && !url.hash && !url.username && !url.password;
    }, "Expected an HTTP or HTTPS origin without credentials, path, query or fragment")
    .transform((value) => new URL(value).origin);
const postgres = z.url({ protocol: /^postgres(ql)?$/ });
const flag = optional(z.enum(["true", "false"]).transform((value) => value === "true"));

export const environment = z
    .object({
        NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
        APP_ORIGIN: origin,
        BETTER_AUTH_URL: optional(origin),
        BETTER_AUTH_SECRET: z.string().min(32),
        DATABASE_URL: postgres,
        TEST_DATABASE_URL: optional(postgres),
        REDIS_URL: optional(z.url({ protocol: /^rediss?$/ })),
        S3_ENDPOINT: optional(http),
        S3_PUBLIC_BASE_URL: optional(http),
        S3_REGION: optional(text),
        S3_BUCKET: optional(text),
        S3_ACCESS_KEY_ID: optional(text),
        S3_SECRET_ACCESS_KEY: optional(text),
        S3_FORCE_PATH_STYLE: flag,
        S3_CONDITIONAL_WRITE: flag.default(false),
        MIRROR_CREDENTIAL_KEY: optional(z.string().min(32)),
        INTERNAL_METRICS_TOKEN: optional(z.string().min(16)),
        AUTOMATION_GITHUB_APPS_FILE: optional(text),
        APIV3_DISTRIBUTION_SIGNER: optional(
            text.refine(isAbsolute, "Expected an absolute executable path"),
        ),
        GITHUB_CLIENT_ID: text,
        GITHUB_CLIENT_SECRET: z.string().min(1),
        BOOTSTRAP_OWNER_GITHUB_ID: optional(
            z.string().regex(/^\d+$/, "Expected a numeric GitHub ID"),
        ),
    })
    .transform((env) => ({ ...env, BETTER_AUTH_URL: env.BETTER_AUTH_URL ?? env.APP_ORIGIN }));
