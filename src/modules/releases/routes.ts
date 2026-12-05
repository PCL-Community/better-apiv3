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
    CreateArtifactSchema,
    CreatePatchSchema,
    CreateReleaseSchema,
    ReleaseDetailSchema,
    ReleaseListSchema,
    ReleaseParamsSchema,
    ReleaseSchema,
    UpdateReleaseSchema,
} from "./schemas";

import {
    createProjectArtifact,
    createProjectPatch,
    createProjectRelease,
    getArtifactMirrorStates,
    getProjectRelease,
    listProjectReleases,
    resyncArtifactMirror,
    updateProjectRelease,
    updateRejectedArtifact,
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

const createRouteDefinition = createRoute({
    method: "post",
    path: "/{orgId}/projects/{projectId}/releases",
    tags,
    operationId: "createProjectRelease",
    summary: "创建版本草稿",
    request: {
        params: ProjectParamsSchema,
        body: { content: { "application/json": { schema: CreateReleaseSchema } } },
    },
    responses: {
        201: {
            description: "已创建的版本",
            content: { "application/json": { schema: ReleaseSchema } },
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

const updateRoute = createRoute({
    method: "patch",
    path: "/{orgId}/projects/{projectId}/releases/{releaseId}",
    tags,
    operationId: "updateProjectRelease",
    summary: "修改版本草稿",
    request: {
        params: ReleaseParamsSchema,
        body: { content: { "application/json": { schema: UpdateReleaseSchema } } },
    },
    responses: {
        200: {
            description: "更新后的版本",
            content: { "application/json": { schema: ReleaseSchema } },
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

const createArtifactRoute = createRoute({
    method: "post",
    path: "/{orgId}/projects/{projectId}/releases/{releaseId}/artifacts",
    tags,
    operationId: "declareProjectArtifact",
    summary: "声明版本产物",
    request: {
        params: ReleaseParamsSchema,
        body: { content: { "application/json": { schema: CreateArtifactSchema } } },
    },
    responses: {
        201: {
            description: "已声明的产物",
            content: { "application/json": { schema: ReleaseDetailSchema } },
        },
        ...errorResponses,
    },
});

const updateArtifactRoute = createRoute({
    method: "patch",
    path: "/{orgId}/projects/{projectId}/releases/{releaseId}/artifacts/{artifactId}",
    tags,
    operationId: "updateRejectedArtifact",
    summary: "重新声明未验证产物",
    request: {
        params: ArtifactParamsSchema,
        body: { content: { "application/json": { schema: CreateArtifactSchema } } },
    },
    responses: {
        200: {
            description: "更新后的产物",
            content: { "application/json": { schema: ReleaseDetailSchema } },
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

const createPatchRoute = createRoute({
    method: "post",
    path: "/{orgId}/projects/{projectId}/releases/{releaseId}/patches",
    tags,
    operationId: "declareProjectPatch",
    summary: "声明外部差分补丁",
    request: {
        params: ReleaseParamsSchema,
        body: { content: { "application/json": { schema: CreatePatchSchema } } },
    },
    responses: {
        201: {
            description: "已声明的补丁",
            content: { "application/json": { schema: ReleaseDetailSchema } },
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

    app.openapi(createRouteDefinition, async (c) => {
        const session = c.get("session");
        const { orgId, projectId } = c.req.valid("param");
        const release = await createProjectRelease(
            session.user.id,
            orgId,
            projectId,
            c.req.valid("json"),
            c.get("requestId") ?? null,
        );
        return c.json(release, 201, {
            location: `/api/v3/organizations/${orgId}/projects/${projectId}/releases/${release.id}`,
        });
    });

    app.openapi(getRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, releaseId } = c.req.valid("param");
        const release = await getProjectRelease(session.user.id, orgId, projectId, releaseId);
        return c.json(release, 200);
    });

    app.openapi(updateRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, releaseId } = c.req.valid("param");
        const release = await updateProjectRelease(
            session.user.id,
            orgId,
            projectId,
            releaseId,
            c.req.valid("json"),
            c.get("requestId") ?? null,
        );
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

    app.openapi(createArtifactRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, releaseId } = c.req.valid("param");
        await createProjectArtifact(
            session.user.id,
            orgId,
            projectId,
            releaseId,
            c.req.valid("json"),
            c.get("requestId") ?? null,
        );
        const release = await getProjectRelease(session.user.id, orgId, projectId, releaseId);
        return c.json(release, 201);
    });

    app.openapi(updateArtifactRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, releaseId, artifactId } = c.req.valid("param");
        await updateRejectedArtifact(
            session.user.id,
            orgId,
            projectId,
            releaseId,
            artifactId,
            c.req.valid("json"),
        );
        const release = await getProjectRelease(session.user.id, orgId, projectId, releaseId);
        return c.json(release, 200);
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

    app.openapi(createPatchRoute, async (c) => {
        const session = c.get("session");
        const { orgId, projectId, releaseId } = c.req.valid("param");
        await createProjectPatch(
            session.user.id,
            orgId,
            projectId,
            releaseId,
            c.req.valid("json"),
            c.get("requestId") ?? null,
        );
        const release = await getProjectRelease(session.user.id, orgId, projectId, releaseId);
        return c.json(release, 201);
    });

    return app;
}
