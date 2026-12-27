import { archValues } from "@/infrastructure/db/schema/enums";
import { ApiError } from "@/infrastructure/http/errors";
import type { AppEnv } from "@/infrastructure/http/middleware";
import { errorResponses } from "@/infrastructure/http/schemas";
import { normalizeProjectLocale } from "@/infrastructure/i18n/locales";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { createHash } from "node:crypto";

import {
    getPublicSparkleAppcast,
    getPublicSparkleNotesHtml,
    getPublicSparkleObject,
} from "./public-service";

const tags = ["Sparkle"];

const PublicParamsSchema = z.object({
    org: z.string().min(1).max(63),
    project: z.string().min(1).max(63),
});

const appcastQuerySchema = z.object({
    arch: z.enum(archValues).optional(),
    package_format: z
        .string()
        .trim()
        .min(1)
        .max(32)
        .regex(/^[a-z0-9][a-z0-9-]{0,31}$/)
        .optional(),
});

const appcastRoute = createRoute({
    method: "get",
    path: "/{org}/{project}/sparkle/{channel}/appcast.xml",
    tags,
    operationId: "getPublicSparkleAppcast",
    summary: "获取频道 Sparkle Appcast XML，Link 响应头提供 ML-DSA-87 和 RSA-4096 签名地址",
    request: {
        params: PublicParamsSchema.extend({
            channel: z.string().min(1).max(63),
        }),
        query: appcastQuerySchema,
    },
    responses: {
        200: {
            description: "Sparkle Appcast XML",
            content: { "application/xml": { schema: z.string() } },
        },
        ...errorResponses,
    },
});

const sparkleObjectRoute = createRoute({
    method: "get",
    path: "/{org}/{project}/sparkle/publications/{file}",
    tags,
    operationId: "getPublicSparkleObject",
    summary: "获取不可变 Sparkle Appcast XML 或分离签名 (.mldsa / .rsa)",
    request: {
        params: PublicParamsSchema.extend({
            file: z.string().regex(/^[0-9a-f]{64}\.xml(?:\.mldsa|\.rsa)?$/),
        }),
    },
    responses: {
        200: {
            description: "不可变 XML 或签名原始字节",
            content: { "application/octet-stream": { schema: z.string() } },
        },
        ...errorResponses,
    },
});

const sparkleNotesHtmlRoute = createRoute({
    method: "get",
    path: "/{org}/{project}/sparkle/notes/{releaseId}/{file}",
    tags,
    operationId: "getPublicSparkleReleaseNotesHtml",
    summary: "获取净化后的 Sparkle HTML 发布说明",
    request: {
        params: PublicParamsSchema.extend({
            releaseId: z.uuid(),
            file: z.string()
                .endsWith(".html")
                .refine(file => !!normalizeProjectLocale(file.slice(0, -5))),
        }),
    },
    responses: {
        200: {
            description: "净化后的 HTML 发布说明",
            content: { "text/html": { schema: z.string() } },
        },
        ...errorResponses,
    },
});

function digest(bytes: Uint8Array): string {
    return `sha-256=:${createHash("sha256").update(bytes).digest("base64")}:`;
}

export function createSparklePublicRoutes() {
    const app = new OpenAPIHono<AppEnv>();

    app.openapi(
        appcastRoute,
        (
            async (c: Context<AppEnv>) => {
                const params = c.req.param();
                const org = params.org!;
                const project = params.project!;
                const channel = params.channel!;
                const parsedQuery = appcastQuerySchema.safeParse(c.req.query());
                if (!parsedQuery.success) {
                    throw ApiError.badRequest("VALIDATION_ERROR", "查询参数不合法");
                }
                const pub = await getPublicSparkleAppcast({
                    org,
                    project,
                    channel,
                    arch: parsedQuery.data.arch ?? null,
                    packageFormat: parsedQuery.data.package_format ?? null,
                });
                const xmlPath = `/v3/${org}/${project}/sparkle/publications/${pub.sha256}.xml`;
                const headers: Record<string, string> = {
                    "content-type": "application/xml; charset=utf-8",
                    "content-digest": `sha-256=:${Buffer.from(
                        pub.sha256,
                        "hex",
                    ).toString("base64")}:`,
                    etag: `"${pub.sha256}"`,
                    "cache-control": `public, max-age=${pub.maxAge}, must-revalidate`,
                    "x-content-type-options": "nosniff",
                    link: [
                        `<${xmlPath}.mldsa>; rel="signature"; type="application/octet-stream"`,
                        `<${xmlPath}.rsa>; rel="signature"; type="application/octet-stream"`,
                    ].join(", "),
                };
                if (pub.stale) {
                    headers.warning = "110 - \"Response is Stale\"";
                }
                return c.body(pub.bytes as Uint8Array<ArrayBuffer>, 200, headers);
            }
        ) as never,
    );

    app.openapi(
        sparkleObjectRoute,
        (
            async (c: Context<AppEnv>) => {
                const params = c.req.param();
                const org = params.org!;
                const project = params.project!;
                const file = params.file!;
                const sha256 = file.slice(0, 64);
                const suffix = file.endsWith(".mldsa")
                    ? "mldsa"
                    : file.endsWith(".rsa")
                        ? "rsa"
                        : null;
                const obj = await getPublicSparkleObject({ org, project, sha256, suffix });
                const headers: Record<string, string> = {
                    "content-type": obj.contentType,
                    "cache-control": "public, max-age=31536000, immutable",
                    "x-content-type-options": "nosniff",
                    etag: `"${sha256}${suffix
                        ? `.${suffix}`
                        : ".xml"}"`,
                    "content-digest": digest(obj.bytes),
                };
                if (obj.stale) {
                    headers.warning = "110 - \"Response is Stale\"";
                }
                return c.body(obj.bytes as Uint8Array<ArrayBuffer>, 200, headers);
            }
        ) as never,
    );

    app.openapi(
        sparkleNotesHtmlRoute,
        (
            async (c: Context<AppEnv>) => {
                const params = c.req.param();
                const org = params.org!;
                const project = params.project!;
                const releaseId = params.releaseId!;
                const file = params.file!;
                const locale = file.replace(/\.html$/, "");
                const notes = await getPublicSparkleNotesHtml({
                    org,
                    project,
                    releaseId,
                    locale,
                });
                const bytes = new TextEncoder().encode(notes.html);
                const headers: Record<string, string> = {
                    "content-type": "text/html; charset=utf-8",
                    "content-language": notes.locale,
                    "cache-control": "public, max-age=300, stale-while-revalidate=60",
                    "x-content-type-options": "nosniff",
                    "content-security-policy":
                        "default-src 'none'; img-src https:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
                    etag: `"${createHash("sha256").update(bytes).digest("hex")}"`,
                };
                if (notes.stale) {
                    headers.warning = "110 - \"Response is Stale\"";
                }
                return c.body(bytes as Uint8Array<ArrayBuffer>, 200, headers);
            }
        ) as never,
    );

    return app;
}
