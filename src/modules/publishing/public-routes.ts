import { archValues, deliveryValues, platformValues } from "@/infrastructure/db/schema/enums";
import { getEnv } from "@/infrastructure/env";
import { ApiError } from "@/infrastructure/http/errors";
import type { AppEnv } from "@/infrastructure/http/middleware";
import { errorResponses } from "@/infrastructure/http/schemas";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { createHash } from "node:crypto";

import { parseManifestBytes, projectLegacyManifest } from "./compat";
import {
    getPublicManifest,
    getPublicManifestObject,
    getPublicReleaseNotes,
} from "./public-service";

const tags = ["Manifests"];
const packageSchema = z
    .string()
    .trim()
    .min(1)
    .max(32)
    .regex(/^[a-z0-9][a-z0-9-]{0,31}$/);

const PublicParamsSchema = z.object({
    org: z.string().min(1).max(63),
    project: z.string().min(1).max(63),
});

const manifestQuerySchema = z
    .object({
        platform: z.enum(platformValues),
        arch: z.enum(archValues),
        package_format: packageSchema.optional(),
        package: packageSchema.optional(),
        delivery: z.enum(deliveryValues).optional(),
    })
    .refine((value) => Boolean(value.package_format ?? value.package), {
        message: "package_format 必填",
        path: ["package_format"],
    });

const updateRoute = createRoute({
    method: "get",
    path: "/{org}/{project}/updates/{channel}",
    tags,
    operationId: "getProjectUpdateManifest",
    summary: "获取频道更新清单",
    request: {
        params: PublicParamsSchema.extend({
            channel: z.string().min(1).max(63),
        }),
        query: manifestQuerySchema,
    },
    responses: {
        200: {
            description: "签名更新清单原始字节",
            content: { "application/json": { schema: z.record(z.string(), z.unknown()) } },
        },
        ...errorResponses,
    },
});

const manifestObjectRoute = createRoute({
    method: "get",
    path: "/{org}/{project}/manifests/{file}",
    tags,
    operationId: "getProjectManifestObject",
    summary: "获取不可变清单或签名对象",
    request: {
        params: PublicParamsSchema.extend({
            file: z.string().regex(/^[0-9a-f]{64}\.json(?:\.mldsa|\.rsa)?$/),
        }),
    },
    responses: {
        200: {
            description: "清单或签名原始字节",
            content: { "application/octet-stream": { schema: z.string() } },
        },
        ...errorResponses,
    },
});

const compatRoute = createRoute({
    method: "get",
    path: "/{org}/{project}/compat/updates/{channel}",
    tags: ["Compatibility"],
    operationId: "getLegacyUpdateManifest",
    summary: "获取无签名的 APIv2 兼容清单投影",
    request: {
        params: PublicParamsSchema.extend({
            channel: z.string().min(1).max(63),
        }),
        query: manifestQuerySchema,
    },
    responses: {
        200: {
            description: "兼容清单",
            content: { "application/json": { schema: z.record(z.string(), z.unknown()) } },
        },
        ...errorResponses,
    },
});

const releaseNotesRoute = createRoute({
    method: "get",
    path: "/{org}/{project}/releases/{releaseId}/notes",
    tags: ["Releases"],
    operationId: "getPublicReleaseNotes",
    summary: "获取本地化发布说明",
    request: {
        params: PublicParamsSchema.extend({ releaseId: z.uuid() }),
        query: z.object({ locale: z.string().min(2).max(16).optional() }),
    },
    responses: {
        200: {
            description: "发布说明",
            content: {
                "application/json": {
                    schema: z.object({
                        releaseId: z.uuid(),
                        version: z.string(),
                        versionCode: z.number().int(),
                        requestedLocale: z.string(),
                        locale: z.string(),
                        fallbackUsed: z.boolean(),
                        availableLocales: z.array(z.string()),
                        notesMarkdown: z.string(),
                    }),
                },
            },
        },
        ...errorResponses,
    },
});

function digest(bytes: Uint8Array): string {
    return `sha-256=:${createHash("sha256").update(bytes).digest("base64")}:`;
}

function manifestHeaders(sha256: string, cacheControl: string): Record<string, string> {
    return {
        "content-type": "application/json",
        "content-digest": `sha-256=:${Buffer.from(sha256, "hex").toString("base64")}:`,
        etag: `"${sha256}"`,
        "cache-control": cacheControl,
        "x-content-type-options": "nosniff",
    };
}

export function createPublishingPublicRoutes() {
    const app = new OpenAPIHono<AppEnv>();

    app.openapi(
        updateRoute,
        (
            async (c: Context<AppEnv>) => {
                const params = c.req.param();
                const org = params.org!;
                const project = params.project!;
                const channel = params.channel!;
                const parsedQuery = manifestQuerySchema.safeParse(c.req.query());
                if (!parsedQuery.success) {
                    throw ApiError.badRequest("VALIDATION_ERROR", "查询参数不合法");
                }
                const query = parsedQuery.data;
                const publication = await getPublicManifest({
                    org,
                    project,
                    channel,
                    platform: query.platform,
                    arch: query.arch,
                    packageFormat: (
                        query.package_format ?? query.package
                    )!,
                    delivery: query.delivery ?? null,
                });
                const manifestPath = `/v3/${org}/${project}/manifests/${publication.sha256}.json`;
                const headers: Record<string, string> = {
                    ...manifestHeaders(
                        publication.sha256,
                        "public, max-age=60, stale-while-revalidate=30",
                    ),
                    link: [
                        `<${manifestPath}.mldsa>; rel="signature"; type="application/octet-stream"`,
                        `<${manifestPath}.rsa>; rel="signature"; type="application/octet-stream"`,
                    ].join(", "),
                };
                if (publication.stale) {
                    headers.warning = "110 - \"Response is Stale\"";
                }
                return c.body(publication.bytes as Uint8Array<ArrayBuffer>, 200, headers);
            }
        ) as never,
    );

    app.openapi(
        manifestObjectRoute,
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
                const object = await getPublicManifestObject({ org, project, sha256, suffix });
                const headers: Record<string, string> = {
                    "content-type": object.contentType,
                    "cache-control": "public, max-age=31536000, immutable",
                    "x-content-type-options": "nosniff",
                    etag: `"${sha256}${suffix
                        ? `.${suffix}`
                        : ".json"}"`,
                    "content-digest": digest(object.bytes),
                };
                if (object.stale) {
                    headers.warning = "110 - \"Response is Stale\"";
                }
                return c.body(object.bytes as Uint8Array<ArrayBuffer>, 200, headers);
            }
        ) as never,
    );

    app.openapi(
        compatRoute,
        (
            async (c: Context<AppEnv>) => {
                if (!getEnv().ENABLE_COMPAT_PROJECTION) {
                    throw ApiError.notFound("COMPAT_DISABLED", "兼容投影未开启");
                }
                const params = c.req.param();
                const parsedQuery = manifestQuerySchema.safeParse(c.req.query());
                if (!parsedQuery.success) {
                    throw ApiError.badRequest("VALIDATION_ERROR", "查询参数不合法");
                }
                const query = parsedQuery.data;
                const publication = await getPublicManifest({
                    org: params.org!,
                    project: params.project!,
                    channel: params.channel!,
                    platform: query.platform,
                    arch: query.arch,
                    packageFormat: (
                        query.package_format ?? query.package
                    )!,
                    delivery: query.delivery ?? null,
                });
                const headers: Record<string, string> = {
                    "cache-control": "public, max-age=60, stale-while-revalidate=30",
                    "x-compat-projection": "unsigned",
                };
                if (publication.stale) {
                    headers.warning = "110 - \"Response is Stale\"";
                }
                return c.json(
                    projectLegacyManifest(parseManifestBytes(publication.bytes)),
                    200,
                    headers,
                );
            }
        ) as never,
    );

    app.openapi(releaseNotesRoute, async (c) => {
        const { org, project, releaseId } = c.req.valid("param");
        const { locale } = c.req.valid("query");
        const { stale, ...notes } = await getPublicReleaseNotes({
            org,
            project,
            releaseId,
            queryLocale: locale ?? null,
            acceptLanguage: c.req.header("accept-language") ?? null,
        });
        const headers: Record<string, string> = {
            "cache-control": "public, max-age=60, stale-while-revalidate=30",
            "content-language": notes.locale,
            vary: "Accept-Language",
        };
        if (stale) {
            headers.warning = "110 - \"Response is Stale\"";
        }
        return c.json(notes, 200, headers);
    });

    return app;
}
