import { getDb } from "@/infrastructure/db";
import { archValues, platformValues } from "@/infrastructure/db/schema/enums";
import { ApiError } from "@/infrastructure/http/errors";
import type { AppEnv } from "@/infrastructure/http/middleware";
import { errorResponses } from "@/infrastructure/http/schemas";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";

import { getPublicProjectBySlugs, listChannels, listTargets } from "./queries";

const projectTags = ["Projects"];
const manifestTags = ["Manifests"];

const packageSchema = z
    .string()
    .trim()
    .min(1)
    .max(32)
    .regex(/^[a-z0-9][a-z0-9-]{0,31}$/);

const PublicProjectSchema = z
    .object({
        organization: z.object({
            slug: z.string(),
            name: z.string(),
        }),
        project: z.object({
            slug: z.string(),
            name: z.string(),
            defaultLocale: z.string(),
            supportedLocales: z.array(z.string()),
        }),
        channels: z.array(
            z.object({
                slug: z.string(),
                name: z.string(),
            }),
        ),
        targets: z.array(
            z.object({
                platform: z.enum(platformValues),
                arch: z.enum(archValues),
                packageFormat: z.string(),
                delivery: z.enum(["direct", "package_repo"]),
                patchSupported: z.boolean(),
                label: z.string().nullable(),
            }),
        ),
    })
    .openapi("PublicProject");

const PublicProjectParamsSchema = z.object({
    org: z.string().min(1).max(63),
    project: z.string().min(1).max(63),
});

const projectRoute = createRoute({
    method: "get",
    path: "/{org}/{project}",
    tags: projectTags,
    operationId: "getPublicProject",
    summary: "获取公开项目元数据",
    request: { params: PublicProjectParamsSchema },
    responses: {
        200: {
            description: "项目元数据",
            content: { "application/json": { schema: PublicProjectSchema } },
        },
        ...errorResponses,
    },
});

const manifestQuerySchema = z.object({
    platform: z.enum(platformValues),
    arch: z.enum(archValues),
    package: packageSchema,
});

const manifestRoute = createRoute({
    method: "get",
    path: "/{org}/{project}/updates/{channel}",
    tags: manifestTags,
    operationId: "getProjectUpdateManifest",
    summary: "获取频道更新清单",
    request: {
        params: PublicProjectParamsSchema.extend({
            channel: z.string().min(1).max(63),
        }),
        query: manifestQuerySchema,
    },
    responses: {
        200: {
            description: "更新清单",
            content: { "application/json": { schema: z.record(z.string(), z.unknown()) } },
        },
        ...errorResponses,
    },
});

const manifestObjectRoute = createRoute({
    method: "get",
    path: "/{org}/{project}/manifests/{file}",
    tags: manifestTags,
    operationId: "getProjectManifestObject",
    summary: "获取不可变清单对象（文件名包含 .json）",
    request: {
        params: PublicProjectParamsSchema.extend({
            file: z.string().regex(/^[0-9a-f]{64}\.json$/),
        }),
    },
    responses: {
        200: {
            description: "清单对象",
            content: { "application/json": { schema: z.record(z.string(), z.unknown()) } },
        },
        ...errorResponses,
    },
});

export function createProjectPublicRoutes() {
    const app = new OpenAPIHono<AppEnv>();

    app.openapi(projectRoute, async (c) => {
        const { org, project } = c.req.valid("param");
        const db = getDb();
        const row = await getPublicProjectBySlugs(db, org, project);
        if (!row) {
            throw ApiError.notFound("PROJECT_NOT_FOUND", "项目不存在");
        }

        const [channels, targets] = await Promise.all([
            listChannels(db, row.project.id),
            listTargets(db, row.project.id),
        ]);

        const payload = {
            organization: {
                slug: row.organization.slug,
                name: row.organization.name,
            },
            project: {
                slug: row.project.slug,
                name: row.project.name,
                defaultLocale: row.project.defaultLocale,
                supportedLocales: row.project.supportedLocales,
            },
            channels: channels.map((channel) => (
                {
                    slug: channel.slug,
                    name: channel.name,
                }
            )),
            targets: targets.map((target) => (
                {
                    platform: target.platform,
                    arch: target.arch,
                    packageFormat: target.packageFormat,
                    delivery: target.delivery,
                    patchSupported: target.patchSupported,
                    label: target.label,
                }
            )),
        };

        return c.json(payload, 200, {
            "cache-control": "public, max-age=300",
        });
    });

    app.openapi(manifestRoute, async (c) => {
        const { org, project } = c.req.valid("param");
        const row = await getPublicProjectBySlugs(getDb(), org, project);
        if (!row) {
            throw ApiError.notFound("PROJECT_NOT_FOUND", "项目不存在");
        }

        throw ApiError.notFound("NO_DEPLOYMENT", "当前频道没有可用部署");
    });

    app.openapi(manifestObjectRoute, async (c) => {
        const { org, project } = c.req.valid("param");
        const row = await getPublicProjectBySlugs(getDb(), org, project);
        if (!row) {
            throw ApiError.notFound("PROJECT_NOT_FOUND", "项目不存在");
        }

        throw ApiError.notFound("MANIFEST_NOT_FOUND", "清单不存在");
    });

    return app;
}
