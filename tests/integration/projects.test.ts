import { getDb } from "@/infrastructure/db";
import { releaseDrafts } from "@/infrastructure/db/schema";
import { beforeEach, describe, expect, it } from "vitest";

import { createTestAdminApp, jsonHeaders, makeSession } from "../helpers/app";
import {
    addChannel,
    addMember,
    createOrganization,
    createProject,
    createUser,
    truncateAll,
} from "../helpers/db";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const OWNER = "user_owner";
const EDITOR = "user_editor";
const VIEWER = "user_viewer";

const ownerSession = makeSession({ userId: OWNER, name: "Owner", email: "owner@example.com" });
const editorSession = makeSession({
    userId: EDITOR,
    name: "Editor",
    email: "editor@example.com",
});
const viewerSession = makeSession({
    userId: VIEWER,
    name: "Viewer",
    email: "viewer@example.com",
});

async function seed() {
    await createUser({ id: OWNER, name: "Owner", email: "owner@example.com" });
    await createUser({ id: EDITOR, name: "Editor", email: "editor@example.com" });
    await createUser({ id: VIEWER, name: "Viewer", email: "viewer@example.com" });
    await createOrganization({ id: ORG_A, slug: "acme", name: "Acme" });
    await createOrganization({ id: ORG_B, slug: "other", name: "Other" });
    await addMember({ organizationId: ORG_A, userId: OWNER, role: "owner" });
    await addMember({ organizationId: ORG_A, userId: EDITOR, role: "editor" });
    await addMember({ organizationId: ORG_A, userId: VIEWER, role: "viewer" });
    await addMember({ organizationId: ORG_B, userId: OWNER, role: "owner" });
}

describe("projects API", () => {
    beforeEach(async () => {
        await truncateAll();
        await seed();
    });

    it("creates a project with channels and returns it", async () => {
        const app = createTestAdminApp(editorSession);
        const response = await app.request(`/api/v3/organizations/${ORG_A}/projects`, {
            method: "POST",
            headers: jsonHeaders,
            body: JSON.stringify({
                slug: "pcl-ce",
                name: "PCL CE",
                defaultLocale: "zh-CN",
                supportedLocales: ["zh-CN", "en-US"],
                channels: [{ slug: "stable", name: "稳定版" }],
            }),
        });

        expect(response.status).toBe(201);
        const body = (
            await response.json()
        ) as {
            id: string;
            slug: string;
            defaultLocale: string;
            supportedLocales: string[];
        };
        expect(body.slug).toBe("pcl-ce");
        expect(body.defaultLocale).toBe("zh-CN");
        expect(body.supportedLocales).toEqual(["zh-CN", "en-US"]);

        const channels = await app.request(
            `/api/v3/organizations/${ORG_A}/projects/${body.id}/channels`,
        );
        expect(channels.status).toBe(200);
        const channelBody = (
            await channels.json()
        ) as { items: Array<{ slug: string }> };
        expect(channelBody.items.map((item) => item.slug)).toEqual(["stable"]);
    });

    it("rejects a duplicate project slug with 409", async () => {
        const app = createTestAdminApp(editorSession);
        const body = JSON.stringify({ slug: "pcl-ce", name: "PCL CE" });

        expect(
            (
                await app.request(`/api/v3/organizations/${ORG_A}/projects`, {
                    method: "POST",
                    headers: jsonHeaders,
                    body,
                })
            ).status,
        ).toBe(201);

        const duplicate = await app.request(`/api/v3/organizations/${ORG_A}/projects`, {
            method: "POST",
            headers: jsonHeaders,
            body,
        });
        expect(duplicate.status).toBe(409);
        expect((
            (
                await duplicate.json()
            ) as { code: string }
        ).code).toBe("PROJECT_SLUG_CONFLICT");
    });

    it("forbids viewers from creating projects", async () => {
        const app = createTestAdminApp(viewerSession);
        const response = await app.request(`/api/v3/organizations/${ORG_A}/projects`, {
            method: "POST",
            headers: jsonHeaders,
            body: JSON.stringify({ slug: "viewer-project", name: "Nope" }),
        });
        expect(response.status).toBe(403);
    });

    it("hides projects from another organization with 404", async () => {
        const other = await createProject({ organizationId: ORG_B, slug: "other-project" });
        const app = createTestAdminApp(ownerSession);
        const response = await app.request(`/api/v3/organizations/${ORG_A}/projects/${other.id}`);
        expect(response.status).toBe(404);
    });

    it("creates targets and rejects duplicates", async () => {
        const app = createTestAdminApp(editorSession);
        const project = await createProject({ organizationId: ORG_A, slug: "pcl-ce" });
        const path = `/api/v3/organizations/${ORG_A}/projects/${project.id}/targets`;
        const body = JSON.stringify({
            platform: "windows",
            arch: "x64",
            packageFormat: "portable",
        });

        expect((
            await app.request(path, { method: "POST", headers: jsonHeaders, body })
        ).status).toBe(
            201,
        );

        const duplicate = await app.request(path, {
            method: "POST",
            headers: jsonHeaders,
            body,
        });
        expect(duplicate.status).toBe(409);
        expect((
            (
                await duplicate.json()
            ) as { code: string }
        ).code).toBe("TARGET_EXISTS");
    });

    it.each([
        ["windows", "x64", "deb", 400],
        ["macos", "arm64", "rpm", 400],
        ["linux", "universal", "deb", 400],
        ["linux", "arm64", "deb", 201],
        ["linux", "x64", "rpm", 201],
    ] as const)(
        "checks repository support for %s %s %s",
        async (platform, arch, packageFormat, status) => {
            const app = createTestAdminApp(editorSession);
            const project = await createProject({ organizationId: ORG_A, slug: "pcl-ce" });
            const response = await app.request(
                `/api/v3/organizations/${ORG_A}/projects/${project.id}/targets`,
                {
                    method: "POST",
                    headers: jsonHeaders,
                    body: JSON.stringify({
                        platform,
                        arch,
                        packageFormat,
                        delivery: "package_repo",
                    }),
                },
            );
            expect(response.status).toBe(status);
            if (status === 201) {
                expect(await response.json()).toMatchObject({
                    packageFormat,
                });
            }
        },
    );

    it("validates target package slugs", async () => {
        const app = createTestAdminApp(editorSession);
        const project = await createProject({ organizationId: ORG_A, slug: "pcl-ce" });
        const response = await app.request(
            `/api/v3/organizations/${ORG_A}/projects/${project.id}/targets`,
            {
                method: "POST",
                headers: jsonHeaders,
                body: JSON.stringify({
                    platform: "windows",
                    arch: "x64",
                    packageFormat: "Portable Build",
                }),
            },
        );
        expect(response.status).toBe(400);
    });

    it("protects a maintainer's release draft when an editor deletes its channel", async () => {
        const { id: projectId } = await createProject({ organizationId: ORG_A, slug: "pcl-ce" });
        await addChannel({ organizationId: ORG_A, projectId, slug: "stable" });
        const { id: channelId } = await addChannel({
            organizationId: ORG_A,
            projectId,
            slug: "beta",
        });
        await getDb().insert(releaseDrafts).values({
            projectId, channelId, version: "1.0.0", translations: { "en-US": "Beta notes" },
        });
        const response = await createTestAdminApp(editorSession).request(
            `/api/v3/organizations/${ORG_A}/projects/${projectId}/channels/${channelId}`,
            { method: "DELETE", headers: jsonHeaders },
        );
        expect(response.status).toBe(409);
        expect(await getDb().select().from(releaseDrafts))
            .toMatchObject([{ channelId, version: "1.0.0" }]);
    });

    it("keeps at least one channel", async () => {
        const app = createTestAdminApp(editorSession);
        const project = await createProject({ organizationId: ORG_A, slug: "pcl-ce" });
        await addChannel({
            organizationId: ORG_A,
            projectId: project.id,
            slug: "stable",
            name: "稳定版",
        });
        const created = await app.request(
            `/api/v3/organizations/${ORG_A}/projects/${project.id}/channels`,
            {
                method: "POST",
                headers: jsonHeaders,
                body: JSON.stringify({ slug: "beta", name: "测试版" }),
            },
        );
        const beta = (
            await created.json()
        ) as { id: string };

        const list = await app.request(
            `/api/v3/organizations/${ORG_A}/projects/${project.id}/channels`,
        );
        const channels = (
            await list.json()
        ) as { items: Array<{ id: string; slug: string }> };
        expect(channels.items).toHaveLength(2);

        const betaDelete = await app.request(
            `/api/v3/organizations/${ORG_A}/projects/${project.id}/channels/${beta.id}`,
            { method: "DELETE", headers: jsonHeaders },
        );
        expect(betaDelete.status).toBe(204);

        const stable = channels.items.find((item) => item.slug === "stable")!;
        const lastDelete = await app.request(
            `/api/v3/organizations/${ORG_A}/projects/${project.id}/channels/${stable.id}`,
            { method: "DELETE", headers: jsonHeaders },
        );
        expect(lastDelete.status).toBe(409);
        expect((
            (
                await lastDelete.json()
            ) as { code: string }
        ).code).toBe("LAST_CHANNEL");
    });

    it("requires maintainer for locale changes", async () => {
        const project = await createProject({
            organizationId: ORG_A,
            slug: "pcl-ce",
            supportedLocales: ["zh-CN", "en-US"],
        });
        const editorApp = createTestAdminApp(editorSession);
        const editorResponse = await editorApp.request(
            `/api/v3/organizations/${ORG_A}/projects/${project.id}`,
            {
                method: "PATCH",
                headers: jsonHeaders,
                body: JSON.stringify({ supportedLocales: ["zh-CN"] }),
            },
        );
        expect(editorResponse.status).toBe(403);

        const ownerApp = createTestAdminApp(ownerSession);
        const ownerResponse = await ownerApp.request(
            `/api/v3/organizations/${ORG_A}/projects/${project.id}`,
            {
                method: "PATCH",
                headers: jsonHeaders,
                body: JSON.stringify({ supportedLocales: ["zh-CN"] }),
            },
        );
        expect(ownerResponse.status).toBe(200);
    });
});
