import type { AppEnv } from "@/infrastructure/http/middleware";
import { errorResponses } from "@/infrastructure/http/schemas";
import { JobSchema } from "@/modules/jobs/schemas";
import { toJobDto } from "@/modules/jobs/service";
import { ProjectParamsSchema } from "@/modules/projects/schemas";
import { createRoute, OpenAPIHono } from "@hono/zod-openapi";

import {
    ArtifactMirrorParamsSchema,
    ArtifactMirrorStateListSchema,
    ArtifactParamsSchema,
    ReleaseDetailSchema,
    ReleaseListSchema,
    ReleaseParamsSchema,
} from "./schemas";
import {
    getArtifactMirrorStates,
    getProjectRelease,
    listProjectReleases,
    resyncArtifactMirror,
} from "./service";

const tags = ["Releases"];

const listRoute = createRoute({
    method: "get",
    path: "/{orgId}/projects/{projectId}/releases",
    tags,
    operationId: "listProjectReleases",
    summary: "列出项目版本",
    request: { params: ProjectParamsSchema },
    responses: {
        200: {
            description: "版本列表",
            content: { "application/json": { schema: ReleaseListSchema } },
        },
        ...errorResponses,
    },
});

const getRoute = createRoute({
    method: "get",
    path: "/{orgId}/projects/{projectId}/releases/{releaseId}",
    tags,
    operationId: "getProjectRelease",
    summary: "获取版本详情",
    request: { params: ReleaseParamsSchema },
    responses: {
        200: {
            description: "版本详情",
            content: { "application/json": { schema: ReleaseDetailSchema } },
        },
        ...errorResponses,
    },
});

const artifactMirrorsRoute = createRoute({
    method: "get",
    path: "/{orgId}/projects/{projectId}/releases/{releaseId}/artifacts/{artifactId}/mirrors",
    tags,
    operationId: "getArtifactMirrorStates",
    summary: "获取产物的镜像同步状态",
    request: { params: ArtifactParamsSchema },
    responses: {
        200: {
            description: "镜像状态",
            content: { "application/json": { schema: ArtifactMirrorStateListSchema } },
        },
        ...errorResponses,
    },
});

const resyncMirrorRoute = createRoute({
    method: "post",
    path: "/{orgId}/projects/{projectId}/releases/{releaseId}/artifacts/{artifactId}/mirrors/{mirrorId}/resync",
    tags,
    operationId: "resyncArtifactMirror",
    summary: "重新同步产物镜像",
    request: { params: ArtifactMirrorParamsSchema },
    responses: {
        202: {
            description: "镜像同步任务",
            content: { "application/json": { schema: JobSchema } },
        },
        ...errorResponses,
    },
});

export function createReleaseRoutes() {
    const app = new OpenAPIHono<AppEnv>();

    app.openapi(listRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId } = c.req.valid("param");
        const items = await listProjectReleases(session.user.id, orgId, projectId);
        return c.json({ items, nextCursor: null }, 200);
    });

    app.openapi(getRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, releaseId } = c.req.valid("param");
        const release = await getProjectRelease(session.user.id, orgId, projectId, releaseId);
        return c.json(release, 200);
    });

    app.openapi(artifactMirrorsRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, releaseId, artifactId } = c.req.valid("param");
        const items = await getArtifactMirrorStates(
            session.user.id,
            orgId,
            projectId,
            releaseId,
            artifactId,
        );
        return c.json({ items }, 200);
    });

    app.openapi(resyncMirrorRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, releaseId, artifactId, mirrorId } = c.req.valid("param");
        const job = await resyncArtifactMirror(
            session.user.id,
            orgId,
            projectId,
            releaseId,
            artifactId,
            mirrorId,
            c.get("requestId") ?? null,
        );
        return c.json(toJobDto(job), 202);
    });

    return app;
}
