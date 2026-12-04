import {
    getHeartbeatStore,
    type HeartbeatStore,
    resetHeartbeatStoreForTests,
    setHeartbeatStoreForTests,
} from "@/modules/lobby/stores";
import { createPublicApp } from "@/server/public-app";
import { beforeEach, describe, expect, it } from "vitest";

import { createTestAdminApp, jsonHeaders, makeSession } from "../helpers/app";
import {
    addMember,
    createOrganization,
    createProject,
    createUser,
    truncateAll,
} from "../helpers/db";

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const ORG_SLUG = "acme";
const PROJECT_SLUG = "pcl-ce";
const OWNER = "user_owner";
const EDITOR = "user_editor";
const MAINTAINER = "user_maintainer";

const editorSession = makeSession({
    userId: EDITOR,
    name: "Editor",
    email: "editor@example.com",
});
const maintainerSession = makeSession({
    userId: MAINTAINER,
    name: "Maintainer",
    email: "maintainer@example.com",
});

async function seed() {
    await createUser({ id: OWNER, name: "Owner", email: "owner@example.com" });
    await createUser({ id: EDITOR, name: "Editor", email: "editor@example.com" });
    await createUser({
        id: MAINTAINER,
        name: "Maintainer",
        email: "maintainer@example.com",
    });
    await createOrganization({ id: ORG_ID, slug: ORG_SLUG, name: "Acme" });
    await addMember({ organizationId: ORG_ID, userId: OWNER, role: "owner" });
    await addMember({ organizationId: ORG_ID, userId: EDITOR, role: "editor" });
    await addMember({ organizationId: ORG_ID, userId: MAINTAINER, role: "maintainer" });
}

async function createFixture() {
    const project = await createProject({
        organizationId: ORG_ID,
        slug: PROJECT_SLUG,
        supportedLocales: ["zh-CN"],
    });
    const editorApp = createTestAdminApp(editorSession);
    const serviceResponse = await editorApp.request(
        `/api/v3/organizations/${ORG_ID}/projects/${project.id}/lobby/services`,
        {
            method: "POST",
            headers: jsonHeaders,
            body: JSON.stringify({
                slug: "auth",
                name: "认证服务",
                critical: true,
                staleAfterSeconds: 60,
            }),
        },
    );
    expect(serviceResponse.status).toBe(201);
    return {
        project,
        service: (
            await serviceResponse.json()
        ) as { id: string; slug: string },
    };
}

describe("lobby API", () => {
    beforeEach(async () => {
        resetHeartbeatStoreForTests();
        await truncateAll();
        await seed();
    });

    it("creates a service credential, accepts a heartbeat, and aggregates status", async () => {
        const { project, service } = await createFixture();
        const maintainerApp = createTestAdminApp(maintainerSession);

        const credentialResponse = await maintainerApp.request(
            `/api/v3/organizations/${ORG_ID}/projects/${project.id}/lobby/services/${service.id}/credentials`,
            { method: "POST", headers: jsonHeaders, body: JSON.stringify({}) },
        );
        expect(credentialResponse.status).toBe(201);
        const credential = (
            await credentialResponse.json()
        ) as { token: string };

        const publicApp = createPublicApp();
        const heartbeat = await publicApp.request(
            `/v3/${ORG_SLUG}/${PROJECT_SLUG}/lobby/services/auth/heartbeat`,
            {
                method: "POST",
                headers: {
                    "content-type": "application/json",
                    authorization: `Bearer ${credential.token}`,
                },
                body: JSON.stringify({ status: "operational", reason: "ok" }),
            },
        );
        expect(heartbeat.status).toBe(200);

        const status = await publicApp.request(`/v3/${ORG_SLUG}/${PROJECT_SLUG}/lobby/status`);
        expect(status.status).toBe(200);
        const statusBody = (
            await status.json()
        ) as {
            status: string;
            services: Array<{ status: string; reason: string | null }>;
        };
        expect(statusBody.status).toBe("operational");
        expect(statusBody.services[0]?.status).toBe("operational");
        expect(statusBody.services[0]?.reason).toBe("ok");

        const etag = status.headers.get("etag");
        expect(etag).toBeTruthy();
        const cached = await publicApp.request(`/v3/${ORG_SLUG}/${PROJECT_SLUG}/lobby/status`, {
            headers: { "if-none-match": etag! },
        });
        expect(cached.status).toBe(304);
    });

    it("rejects a revoked credential", async () => {
        const { project, service } = await createFixture();
        const maintainerApp = createTestAdminApp(maintainerSession);

        const credentialResponse = await maintainerApp.request(
            `/api/v3/organizations/${ORG_ID}/projects/${project.id}/lobby/services/${service.id}/credentials`,
            { method: "POST", headers: jsonHeaders, body: JSON.stringify({}) },
        );
        const credential = (
            await credentialResponse.json()
        ) as { id: string; token: string };

        await maintainerApp.request(
            `/api/v3/organizations/${ORG_ID}/projects/${project.id}/lobby/services/${service.id}/credentials/${credential.id}`,
            { method: "DELETE", headers: jsonHeaders },
        );

        const publicApp = createPublicApp();
        const heartbeat = await publicApp.request(
            `/v3/${ORG_SLUG}/${PROJECT_SLUG}/lobby/services/auth/heartbeat`,
            {
                method: "POST",
                headers: {
                    "content-type": "application/json",
                    authorization: `Bearer ${credential.token}`,
                },
                body: JSON.stringify({ status: "operational" }),
            },
        );
        expect(heartbeat.status).toBe(401);
    });

    it("marks a stale heartbeat as unknown and maintenance overrides it", async () => {
        const { project, service } = await createFixture();
        const maintainerApp = createTestAdminApp(maintainerSession);

        const credentialResponse = await maintainerApp.request(
            `/api/v3/organizations/${ORG_ID}/projects/${project.id}/lobby/services/${service.id}/credentials`,
            { method: "POST", headers: jsonHeaders, body: JSON.stringify({}) },
        );
        const credential = (
            await credentialResponse.json()
        ) as { token: string };

        const publicApp = createPublicApp();
        await publicApp.request(`/v3/${ORG_SLUG}/${PROJECT_SLUG}/lobby/services/auth/heartbeat`, {
            method: "POST",
            headers: {
                "content-type": "application/json",
                authorization: `Bearer ${credential.token}`,
            },
            body: JSON.stringify({ status: "operational" }),
        });

        const store = getHeartbeatStore();
        await store.set(
            service.id,
            {
                status: "operational",
                reason: null,
                observedAt: new Date(Date.now() - 120_000).toISOString(),
                validUntil: new Date(Date.now() - 60_000).toISOString(),
            },
            60,
        );

        const stale = await publicApp.request(`/v3/${ORG_SLUG}/${PROJECT_SLUG}/lobby/status`);
        const staleBody = (
            await stale.json()
        ) as { status: string };
        expect(staleBody.status).toBe("unknown");

        await maintainerApp.request(
            `/api/v3/organizations/${ORG_ID}/projects/${project.id}/lobby/services/${service.id}`,
            {
                method: "PATCH",
                headers: jsonHeaders,
                body: JSON.stringify({ maintenance: true }),
            },
        );

        const maintenance = await publicApp.request(`/v3/${ORG_SLUG}/${PROJECT_SLUG}/lobby/status`);
        const maintenanceBody = (
            await maintenance.json()
        ) as { status: string };
        expect(maintenanceBody.status).toBe("maintenance");
    });

    it("returns unknown and no-store when the heartbeat store is unavailable", async () => {
        const { project, service } = await createFixture();
        const maintainerApp = createTestAdminApp(maintainerSession);
        const credentialResponse = await maintainerApp.request(
            `/api/v3/organizations/${ORG_ID}/projects/${project.id}/lobby/services/${service.id}/credentials`,
            { method: "POST", headers: jsonHeaders, body: JSON.stringify({}) },
        );
        const credential = (
            await credentialResponse.json()
        ) as { token: string };

        const unavailable: HeartbeatStore = {
            async set() {
                throw new Error("unavailable");
            },
            async getMany() {
                throw new Error("unavailable");
            },
            async delete() {
            },
            async isAvailable() {
                return false;
            },
        };
        setHeartbeatStoreForTests(unavailable);

        const publicApp = createPublicApp();
        const status = await publicApp.request(`/v3/${ORG_SLUG}/${PROJECT_SLUG}/lobby/status`);
        expect(status.status).toBe(200);
        expect(status.headers.get("cache-control")).toContain("no-store");
        const body = (
            await status.json()
        ) as { status: string; degradedReason: string | null };
        expect(body.status).toBe("unknown");
        expect(body.degradedReason).toBe("heartbeat_store_unavailable");

        const heartbeat = await publicApp.request(
            `/v3/${ORG_SLUG}/${PROJECT_SLUG}/lobby/services/auth/heartbeat`,
            {
                method: "POST",
                headers: {
                    "content-type": "application/json",
                    authorization: `Bearer ${credential.token}`,
                },
                body: JSON.stringify({ status: "operational" }),
            },
        );
        expect(heartbeat.status).toBe(503);
    });
});
