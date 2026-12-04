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
const EDITOR = "user_editor";
const VIEWER = "user_viewer";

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
    await createUser({ id: EDITOR, name: "Editor", email: "editor@example.com" });
    await createUser({ id: VIEWER, name: "Viewer", email: "viewer@example.com" });
    await createOrganization({ id: ORG_ID, slug: "acme", name: "Acme" });
    await addMember({ organizationId: ORG_ID, userId: EDITOR, role: "editor" });
    await addMember({ organizationId: ORG_ID, userId: VIEWER, role: "viewer" });
}

describe("storage mirrors API", () => {
    beforeEach(async () => {
        await truncateAll();
        await seed();
    });

    it("rejects a non-HTTPS public base URL", async () => {
        const project = await createProject({ organizationId: ORG_ID, slug: "pcl-ce" });
        const app = createTestAdminApp(editorSession);
        const response = await app.request(
            `/api/v3/organizations/${ORG_ID}/projects/${project.id}/mirrors`,
            {
                method: "POST",
                headers: jsonHeaders,
                body: JSON.stringify({
                    name: "bad",
                    kind: "http",
                    publicBaseUrl: "http://mirror.example.com",
                    groupName: "global",
                }),
            },
        );
        expect(response.status).toBe(400);
    });

    it("rejects a plain FTP endpoint", async () => {
        const project = await createProject({ organizationId: ORG_ID, slug: "pcl-ce" });
        const app = createTestAdminApp(editorSession);
        const response = await app.request(
            `/api/v3/organizations/${ORG_ID}/projects/${project.id}/mirrors`,
            {
                method: "POST",
                headers: jsonHeaders,
                body: JSON.stringify({
                    name: "cn",
                    kind: "ftp",
                    endpoint: "ftp://mirror.example.com",
                    publicBaseUrl: "https://mirror.example.com",
                    groupName: "cn",
                }),
            },
        );
        expect(response.status).toBe(400);
    });

    it("creates an FTPS mirror and rejects a duplicate name", async () => {
        const project = await createProject({ organizationId: ORG_ID, slug: "pcl-ce" });
        const app = createTestAdminApp(editorSession);
        const body = JSON.stringify({
            name: "cn",
            kind: "ftp",
            endpoint: "ftps://mirror.example.com",
            publicBaseUrl: "https://mirror.example.com/",
            groupName: "cn",
            required: true,
        });

        const created = await app.request(
            `/api/v3/organizations/${ORG_ID}/projects/${project.id}/mirrors`,
            { method: "POST", headers: jsonHeaders, body },
        );
        expect(created.status).toBe(201);
        const mirror = (
            await created.json()
        ) as { publicBaseUrl: string; required: boolean };
        expect(mirror.publicBaseUrl).toBe("https://mirror.example.com");
        expect(mirror.required).toBe(true);

        const duplicate = await app.request(
            `/api/v3/organizations/${ORG_ID}/projects/${project.id}/mirrors`,
            { method: "POST", headers: jsonHeaders, body },
        );
        expect(duplicate.status).toBe(409);
    });

    it("forbids viewers from creating mirrors", async () => {
        const project = await createProject({ organizationId: ORG_ID, slug: "pcl-ce" });
        const app = createTestAdminApp(viewerSession);
        const response = await app.request(
            `/api/v3/organizations/${ORG_ID}/projects/${project.id}/mirrors`,
            {
                method: "POST",
                headers: jsonHeaders,
                body: JSON.stringify({
                    name: "viewer",
                    kind: "http",
                    publicBaseUrl: "https://mirror.example.com",
                    groupName: "global",
                }),
            },
        );
        expect(response.status).toBe(403);
    });
});
