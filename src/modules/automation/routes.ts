import { getNamespaceVersion, getOrLoadCached } from "@/infrastructure/cache/public-cache";
import { cacheMaxAgeUntil } from "@/infrastructure/http/cache";
import { getDb } from "@/infrastructure/db";
import {
    automationChannels,
    automationPlans,
    channels,
    organizations,
    projectDelegations,
    projects,
    projectTargets,
    releaseDrafts,
} from "@/infrastructure/db/schema";
import { ApiError, problemResponse } from "@/infrastructure/http/errors";
import { type AppEnv, requestContext, secureHeaders } from "@/infrastructure/http/middleware";
import { errorResponses } from "@/infrastructure/http/schemas";
import { requireLockedProjectRole } from "@/modules/access/service";
import { requireProjectRole } from "@/modules/projects/service";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { and, eq, isNotNull } from "drizzle-orm";
import { admit, requestScope } from "@/infrastructure/http/admission";
import { enforceRate } from "@/infrastructure/http/rate-limit";
import { bodyLimit } from "hono/body-limit";
import { currentDelegation, registerDelegation, registration } from "./delegations";
import { draftInput, draftMatch, saveDraft, staleDraft } from "./drafts";
import { receiveFile } from "./files";
import { getHead } from "./github";
import { getBuildProfile, importProfile } from "./profile";
import { repositoryName, sha256, signatureSchema } from "./protocol";
import {
    connectionSchema,
    protectedBranches,
    repositoryError,
    repositoryOptions,
} from "./repository";
import { controlPlan } from "./runner";
import {
    configure,
    draftSchema,
    enqueue,
    missing,
    propose,
    readConfig,
    settingsFor,
    submitSchema,
} from "./service";
import {
    acceptSignature,
    packageSigningTask,
    signerConfig,
    signerId,
    signingTask,
    unsignedNightly,
} from "./signing";

const prefix = "/:orgId/projects/:projectId/automation";
const uuid = z.uuid();

export function createAutomationAdminRoutes() {
    const app = new OpenAPIHono<AppEnv>();
    app.use(`${prefix}/*`, async (c, next) => {
        await requireProjectRole(
            c.get("session").user.id,
            uuid.parse(c.req.param("orgId")),
            uuid.parse(c.req.param("projectId")),
            c.req.method === "PUT" || /\/automation\/repository(?:\/|$)/.test(c.req.path)
                ? "owner"
                : "maintainer",
        );
        c.header("cache-control", "private, no-store");
        await next();
    });
    app.get(prefix, async (c) => c.json(await settingsFor(uuid.parse(c.req.param("projectId")))));
    app.put(`${prefix}/delegation`, async (c) =>
        c.json(
            await registerDelegation(
                uuid.parse(c.req.param("projectId")),
                c.get("session").user.id,
                registration.parse(await c.req.json()),
            ),
        ),
    );
    app.get(`${prefix}/repository`, async (c) =>
        c.json({
            profile: await getBuildProfile(uuid.parse(c.req.param("projectId"))),
            ...(await repositoryOptions(c.get("session").user.id)),
        }),
    );
    app.get(`${prefix}/repository/branches`, async (c) => {
        const repository = repositoryName.parse(c.req.query("repository"));
        try {
            return c.json(await protectedBranches(c.get("session").user.id, repository));
        } catch (error) {
            throw repositoryError(error);
        }
    });
    app.put(`${prefix}/repository`, async (c) => {
        const input = connectionSchema.parse(await c.req.json());
        return c.json({
            profile: await importProfile(
                uuid.parse(c.req.param("projectId")),
                input,
                c.get("session").user.id,
            ),
        });
    });
    app.post(`${prefix}/drafts`, async (c) =>
        c.json(
            await saveDraft(
                c.get("session").user.id,
                uuid.parse(c.req.param("projectId")),
                draftInput.parse(await c.req.json()),
            ),
        ),
    );
    app.delete(`${prefix}/drafts/:id`, async (c) => {
        const rows = await getDb().transaction(async (tx) => {
            await requireLockedProjectRole(
                tx,
                c.get("session").user.id,
                uuid.parse(c.req.param("projectId")),
                "maintainer",
            );
            return tx
                .delete(releaseDrafts)
                .where(
                    draftMatch(
                        uuid.parse(c.req.param("projectId")),
                        uuid.parse(c.req.param("id")),
                        z.coerce.number().int().positive().parse(c.req.query("revision")),
                    ),
                )
                .returning();
        });
        if (!rows.length) {
            throw staleDraft();
        }
        return c.json({ ok: true });
    });
    app.get(`${prefix}/:channelId/source`, async (c) => {
        const channelId = uuid.parse(c.req.param("channelId"));
        const [channel] = await getDb()
            .select()
            .from(channels)
            .where(
                and(
                    eq(channels.id, channelId),
                    eq(channels.projectId, uuid.parse(c.req.param("projectId"))),
                ),
            );
        if (!channel) {
            throw missing();
        }
        const config = await readConfig(channelId);
        return c.json({ commit: await getHead(config.settings) });
    });
    app.get(`${prefix}/targets`, async (c) => {
        const items = await getDb()
            .select()
            .from(projectTargets)
            .where(
                and(
                    eq(projectTargets.projectId, uuid.parse(c.req.param("projectId"))),
                    eq(projectTargets.delivery, "direct"),
                ),
            );
        return c.json({ items });
    });
    app.put(`${prefix}/:channelId`, async (c) => {
        await configure(
            uuid.parse(c.req.param("projectId")),
            uuid.parse(c.req.param("channelId")),
            await c.req.json(),
            c.get("session").user.id,
        );
        return c.json({ ok: true });
    });
    app.post(`${prefix}/:channelId/propose`, async (c) => {
        const config = await readConfig(uuid.parse(c.req.param("channelId")));
        const approval = await propose(
            config,
            draftSchema.parse(await c.req.json()),
            uuid.parse(c.req.param("projectId")),
        );
        return c.json({ approval });
    });
    app.post(`${prefix}/:channelId/publish`, async (c) => {
        const { approval, ...auth } = submitSchema.parse(await c.req.json());
        const id = await enqueue(uuid.parse(c.req.param("channelId")), approval, {
            ...auth,
            userId: c.get("session").user.id,
            projectId: uuid.parse(c.req.param("projectId")),
        });
        return c.json({ id });
    });
    app.post(`${prefix}/:channelId/plans/:id/:action`, async (c) => {
        await controlPlan(
            uuid.parse(c.req.param("channelId")),
            uuid.parse(c.req.param("projectId")),
            uuid.parse(c.req.param("id")),
            z.enum(["retry", "cancel", "pause", "retry-follow-ups"]).parse(c.req.param("action")),
            c.get("session").user.id,
        );
        return c.json({ ok: true });
    });
    return app;
}

export function createMachineApp() {
    const app = new OpenAPIHono<AppEnv>().basePath("/api/v3/automation");
    app.use("*", requestContext({ surface: "machine" }));
    app.use(
        "*",
        admit((path) =>
            path.endsWith("/files")
                ? [{ group: "upload", max: 32 }]
                : [{ group: "machine", max: 32 }],
        ),
    );
    app.use("*", async (c, next) => {
        await enforceRate("machine_request", requestScope.getStore()?.address ?? "unknown", 2400);
        return next();
    });
    app.use("*", secureHeaders());
    app.use("*", async (c, next) => {
        c.header("cache-control", "no-store");
        if (c.req.header("origin")) {
            throw ApiError.forbidden();
        }
        if (!c.req.header("authorization")?.startsWith("Bearer ")) {
            throw ApiError.unauthorized();
        }
        await next();
    });
    app.put("/plans/:id/files", async (c) => {
        await receiveFile(uuid.parse(c.req.param("id")), c.req.raw);
        return c.json({ ok: true });
    });
    app.use("/signing/*", bodyLimit({ maxSize: 16 * 1024 }));
    app.get("/signing/:channelId/package/:id", async (c) => {
        const config = await readConfig(uuid.parse(c.req.param("channelId")));
        const identity = signerId(config, c.req.header("authorization")!.slice(7));
        await enforceRate("signing_read", config.channelId + ":" + identity, 480);
        const task = await packageSigningTask(config, uuid.parse(c.req.param("id")));
        return task ? c.json(task) : c.body(null, 204);
    });
    app.get("/signing/:channelId/delegation", async (c) => {
        const saved = await readConfig(uuid.parse(c.req.param("channelId")));
        const config = signerConfig(saved, c.req.raw.headers);
        const identity = signerId(config, c.req.header("authorization")!.slice(7));
        await enforceRate("signing_read", config.channelId + ":" + identity, 480);
        const [scope] = await getDb()
            .select()
            .from(channels)
            .where(eq(channels.id, config.channelId));
        if (!scope) {
            throw missing();
        }
        const row =
            saved === config
                ? await currentDelegation(getDb(), scope.projectId, config.channelId)
                : config.delegationSha
                  ? (
                        await getDb()
                            .select()
                            .from(projectDelegations)
                            .where(
                                and(
                                    eq(projectDelegations.projectId, scope.projectId),
                                    eq(projectDelegations.digest, config.delegationSha),
                                ),
                            )
                    )[0]
                  : null;
        return row
            ? c.body(row.bundle, 200, { "content-type": "application/json" })
            : c.body(null, 204);
    });
    app.get("/signing/:channelId/unsigned/:id", async (c) => {
        const config = signerConfig(
            await readConfig(uuid.parse(c.req.param("channelId"))),
            c.req.raw.headers,
        );
        const identity = signerId(config, c.req.header("authorization")!.slice(7));
        await enforceRate("signing_read", config.channelId + ":" + identity, 480);
        const receipt = await unsignedNightly(config, uuid.parse(c.req.param("id")));
        return receipt ? c.json(receipt) : c.body(null, 204);
    });
    app.get("/signing/:channelId/next", async (c) => {
        const config = signerConfig(
            await readConfig(uuid.parse(c.req.param("channelId"))),
            c.req.raw.headers,
        );
        const keyid = signerId(config, c.req.header("authorization")!.slice(7));
        await enforceRate("signing_poll", config.channelId + ":" + keyid, 240);
        const task = await signingTask(config, keyid);
        return task ? c.json(task) : c.body(null, 204);
    });
    app.post("/signing/:channelId/:id", async (c) => {
        await acceptSignature(
            uuid.parse(c.req.param("channelId")),
            uuid.parse(c.req.param("id")),
            c.req.header("authorization")!.slice(7),
            signatureSchema.parse(await c.req.json()),
        );
        return c.json({ ok: true });
    });
    app.onError((e, c) => problemResponse(c, e));
    return app;
}

const scope = z.object({ org: z.string().max(63), project: z.string().max(63) });
const responses = {
    200: {
        description: "公开更新元数据",
        content: { "application/json": { schema: z.record(z.string(), z.unknown()) } },
    },
    304: { description: "内容未变更" },
    ...errorResponses,
};
const headRoute = createRoute({
    method: "get",
    path: "/{org}/{project}/channels/{channel}/head",
    tags: ["Public Updates"],
    operationId: "getSignedChannelHead",
    summary: "获取频道双签声明",
    request: { params: scope.extend({ channel: z.string().max(63) }) },
    responses,
});
const indexRoute = createRoute({
    method: "get",
    path: "/{org}/{project}/indexes/{file}",
    tags: ["Public Updates"],
    operationId: "getReleaseIndex",
    summary: "按摘要获取不可变更新索引",
    request: { params: scope.extend({ file: z.string().regex(/^[a-f0-9]{64}\.json$/) }) },
    responses,
});

function headValidity(payload: string) {
    let expiry = NaN;
    try {
        const data = JSON.parse(Buffer.from(payload, "base64").toString("utf8"));
        expiry = Date.parse(data.expiresAt);
    } catch {
        throw ApiError.unavailable("HEAD_INVALID", "更新信息暂时不可用");
    }
    if (!Number.isFinite(expiry) || expiry <= Date.now()) {
        throw ApiError.unavailable("HEAD_EXPIRED", "更新信息已过期，请稍后重试");
    }
    return new Date(expiry);
}

export function createAutomationPublicRoutes() {
    const app = new OpenAPIHono<AppEnv>();
    app.openapi(headRoute, async (c) => {
        const { org, project, channel } = c.req.valid("param");
        const prod = process.env.NODE_ENV === "production";
        const ns = prod ? await getNamespaceVersion(`pub:ns:head:${org}:${project}`) : null;
        const { value: row } = await getOrLoadCached({
            kind: "channel_head",
            key: `pub:head:${org}:${project}:${channel}:v${ns ?? "0"}`,
            ttlSeconds: 2,
            cacheable: prod && ns !== null,
            isUsable: (value) => value.validUntilMs > Date.now(),
            loader: async () => {
                const [result] = await getDb()
                    .select({
                        envelope: automationChannels.signedHead,
                        delegation: automationChannels.delegationSha,
                    })
                    .from(automationChannels)
                    .innerJoin(channels, eq(channels.id, automationChannels.channelId))
                    .innerJoin(projects, eq(projects.id, channels.projectId))
                    .innerJoin(organizations, eq(organizations.id, projects.organizationId))
                    .where(
                        and(
                            eq(organizations.slug, org),
                            eq(projects.slug, project),
                            eq(channels.slug, channel),
                        ),
                    );
                if (!result?.envelope) {
                    throw missing();
                }
                const validUntil = headValidity(result.envelope.payload);
                const json = JSON.stringify(result.envelope);
                const etag = result.delegation
                    ? `"${sha256(json + result.delegation)}"`
                    : null;
                return {
                    json,
                    delegation: result.delegation,
                    etag,
                    validUntilMs: validUntil.getTime(),
                };
            },
        });
        if (row.validUntilMs <= Date.now()) {
            throw ApiError.unavailable("HEAD_EXPIRED", "更新信息已过期，请稍后重试");
        }
        const headers: Record<string, string> = {
            "Content-Type": "application/json; charset=UTF-8",
            "Cache-Control":
                "public, max-age="
                + cacheMaxAgeUntil(new Date(row.validUntilMs), new Date(), 30)
                + ", must-revalidate",
        };
        if (row.delegation && row.etag) {
            headers["X-ApiV3-Delegation"] = row.delegation;
            headers.ETag = row.etag;
        }
        return c.body(row.json, 200, headers);
    });
    app.openapi(
        createRoute({
            method: "get",
            path: "/{org}/{project}/delegations/{file}",
            tags: ["Public Updates"],
            operationId: "getChannelDelegation",
            summary: "按摘要获取根签名授权",
            request: { params: scope.extend({ file: z.string().regex(/^[a-f0-9]{64}\.json$/) }) },
            responses,
        }),
        async (c) => {
            const { org, project, file } = c.req.valid("param");
            const [row] = await getDb()
                .select({ bundle: projectDelegations.bundle })
                .from(projectDelegations)
                .innerJoin(projects, eq(projects.id, projectDelegations.projectId))
                .innerJoin(organizations, eq(organizations.id, projects.organizationId))
                .where(
                    and(
                        eq(organizations.slug, org),
                        eq(projects.slug, project),
                        eq(projectDelegations.digest, file.slice(0, 64)),
                    ),
                );
            if (!row || sha256(row.bundle) !== file.slice(0, 64)) {
                throw missing();
            }
            return new Response(row.bundle, {
                headers: {
                    "content-type": "application/json",
                    "cache-control": "public, max-age=31536000, immutable",
                },
            });
        },
    );
    app.openapi(indexRoute, async (c) => {
        const { org, project, file } = c.req.valid("param");
        const hash = file.slice(0, 64);
        const { value: bytes } = await getOrLoadCached({
            kind: "release_index",
            key: `pub:index:${org}:${project}:${hash}`,
            ttlSeconds: 300,
            cacheable: process.env.NODE_ENV === "production",
            loader: async () => {
                const [row] = await getDb()
                    .select({ bytes: automationPlans.indexBytes })
                    .from(automationPlans)
                    .innerJoin(channels, eq(channels.id, automationPlans.channelId))
                    .innerJoin(projects, eq(projects.id, channels.projectId))
                    .innerJoin(organizations, eq(organizations.id, projects.organizationId))
                    .where(
                        and(
                            eq(organizations.slug, org),
                            eq(projects.slug, project),
                            eq(automationPlans.indexSha, hash),
                            isNotNull(automationPlans.publishedAt),
                        ),
                    );
                if (!row?.bytes || sha256(row.bytes) !== hash) {
                    throw missing();
                }
                return row.bytes;
            },
        });
        return new Response(bytes, {
            headers: {
                "Content-Type": "application/json",
                "Cache-Control": "public, max-age=31536000, immutable",
                ETag: `"${hash}"`,
            },
        });
    });
    return app;
}
