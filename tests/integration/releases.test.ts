import { beforeEach, describe, expect, it } from "vitest";
import { createTestAdminApp, jsonHeaders, makeSession } from "../helpers/app";

import {
    addMember,
    addTarget,
    createOrganization,
    createProject,
    createUser,
    truncateAll,
} from "../helpers/db";

const ORG_ID = "33333333-3333-4333-8333-333333333333";
const PROJECT_ID = "44444444-4444-4444-8444-444444444444";
const OWNER = "release_owner";
const VIEWER = "release_viewer";
const ownerSession = makeSession({ userId: OWNER });
const viewerSession = makeSession({ userId: VIEWER });

async function seed() {
    await createUser({ id: OWNER, name: "Owner", email: "owner@example.com" });
    await createUser({ id: VIEWER, name: "Viewer", email: "viewer@example.com" });
    await createOrganization({ id: ORG_ID, slug: "release-org", name: "Release Org" });
    await addMember({ organizationId: ORG_ID, userId: OWNER, role: "owner" });
    await addMember({ organizationId: ORG_ID, userId: VIEWER, role: "viewer" });
    const project = await createProject({
        id: PROJECT_ID,
        organizationId: ORG_ID,
        slug: "release-project",
        name: "Release Project",
    });
    await addTarget({
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
        platform: "windows",
        arch: "x64",
        packageFormat: "portable",
        delivery: "direct",
    });
    await addTarget({
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
        platform: "linux",
        arch: "x64",
        packageFormat: "deb",
        delivery: "package_repo",
    });
    return project;
}

describe("releases API", () => {
    beforeEach(async () => {
        await truncateAll();
        await seed();
    });

    it("creates a release and rejects duplicate version codes", async () => {
        const app = createTestAdminApp(ownerSession);
        const response = await app.request(
            `/api/v3/organizations/${ORG_ID}/projects/${PROJECT_ID}/releases`,
            {
                method: "POST",
                headers: jsonHeaders,
                body: JSON.stringify({ version: "1.0.0", versionCode: 100 }),
            },
        );
        expect(response.status).toBe(201);
        const release = (
            await response.json()
        ) as { id: string; version: string };
        expect(release.version).toBe("1.0.0");

        const duplicate = await app.request(
            `/api/v3/organizations/${ORG_ID}/projects/${PROJECT_ID}/releases`,
            {
                method: "POST",
                headers: jsonHeaders,
                body: JSON.stringify({ version: "1.0.1", versionCode: 100 }),
            },
        );
        expect(duplicate.status).toBe(409);
    });

    it("allows viewers to read but not create releases", async () => {
        const app = createTestAdminApp(viewerSession);
        const list = await app.request(
            `/api/v3/organizations/${ORG_ID}/projects/${PROJECT_ID}/releases`,
        );
        expect(list.status).toBe(200);
        const create = await app.request(
            `/api/v3/organizations/${ORG_ID}/projects/${PROJECT_ID}/releases`,
            {
                method: "POST",
                headers: jsonHeaders,
                body: JSON.stringify({ version: "1.0.0", versionCode: 100 }),
            },
        );
        expect(create.status).toBe(403);
    });

    it("rejects artifacts for package_repo targets", async () => {
        const app = createTestAdminApp(ownerSession);
        const created = await app.request(
            `/api/v3/organizations/${ORG_ID}/projects/${PROJECT_ID}/releases`,
            {
                method: "POST",
                headers: jsonHeaders,
                body: JSON.stringify({ version: "1.0.0", versionCode: 100 }),
            },
        );
        const release = (
            await created.json()
        ) as { id: string };
        const targets = await app.request(
            `/api/v3/organizations/${ORG_ID}/projects/${PROJECT_ID}/targets`,
        );
        const targetBody = (
            await targets.json()
        ) as {
            items: Array<{ id: string; delivery: string }>;
        };
        const repoTarget = targetBody.items.find((target) => target.delivery === "package_repo");
        expect(repoTarget).toBeTruthy();
        const response = await app.request(
            `/api/v3/organizations/${ORG_ID}/projects/${PROJECT_ID}/releases/${release.id}/artifacts`,
            {
                method: "POST",
                headers: jsonHeaders,
                body: JSON.stringify({
                    targetId: repoTarget!.id,
                    fileName: "app.deb",
                    size: 1024,
                    sha256: "a".repeat(64),
                    format: "single_file",
                }),
            },
        );
        expect(response.status).toBe(400);
        expect((
            (
                await response.json()
            ) as { code: string }
        ).code).toBe(
            "TARGET_DELIVERY_NOT_DIRECT",
        );
    });

    it("declares a direct artifact with a valid format", async () => {
        const app = createTestAdminApp(ownerSession);
        const created = await app.request(
            `/api/v3/organizations/${ORG_ID}/projects/${PROJECT_ID}/releases`,
            {
                method: "POST",
                headers: jsonHeaders,
                body: JSON.stringify({ version: "1.0.0", versionCode: 100 }),
            },
        );
        const release = (
            await created.json()
        ) as { id: string };
        const targets = await app.request(
            `/api/v3/organizations/${ORG_ID}/projects/${PROJECT_ID}/targets`,
        );
        const targetBody = (
            await targets.json()
        ) as {
            items: Array<{ id: string; delivery: string }>;
        };
        const directTarget = targetBody.items.find((target) => target.delivery === "direct");
        const response = await app.request(
            `/api/v3/organizations/${ORG_ID}/projects/${PROJECT_ID}/releases/${release.id}/artifacts`,
            {
                method: "POST",
                headers: jsonHeaders,
                body: JSON.stringify({
                    targetId: directTarget!.id,
                    fileName: "app.exe",
                    size: 1024,
                    sha256: "b".repeat(64),
                    format: "single_file",
                }),
            },
        );
        expect(response.status).toBe(201);
        const detail = (
            await response.json()
        ) as {
            artifacts: Array<{ state: string; target: { packageFormat: string } }>;
        };
        expect(detail.artifacts[0]?.state).toBe("pending_upload");
        expect(detail.artifacts[0]?.target.packageFormat).toBe("portable");
    });
});
