import { getDb } from "@/infrastructure/db";
import { jobs } from "@/infrastructure/db/schema";
import { enqueueMirrorSync } from "@/modules/mirrors/sync";
import { beforeEach, describe, expect, it } from "vitest";

import { createTestAdminApp, jsonHeaders, makeSession } from "../helpers/app";
import {
    addMember,
    addMirror,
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

    it("queues only new enabled mirrors when a sync is repeated", async () => {
        const project = await createProject({ organizationId: ORG_ID, slug: "mirror-sync" });
        const scope = { organizationId: ORG_ID, projectId: project.id };
        const first = await addMirror({ ...scope, name: "first" });
        await addMirror({ ...scope, name: "disabled", enabled: false });
        const object = { ...scope, objectKey: "test.bin", objectSize: 8, objectSha256: "a".repeat(64) };
        const db = getDb();
        await enqueueMirrorSync(db, object);
        const second = await addMirror({ ...scope, name: "second" });
        await enqueueMirrorSync(db, object);
        const rows = await db.select({ payload: jobs.payload }).from(jobs);
        expect(rows.map((row) => row.payload.mirrorId).sort()).toEqual([first.id, second.id].sort());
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

    it(
        "encrypts FTPS/SFTP endpoint credentials at rest and never leaks them to API callers",
        async () => {
            const { getDb } = await import("@/infrastructure/db");
            const { storageMirrors } = await import("@/infrastructure/db/schema");
            const { eq } = await import("drizzle-orm");
            const project = await createProject({
                organizationId: ORG_ID,
                slug: "secret-mirror-proj",
            });
            const editorApp = createTestAdminApp(editorSession);
            const created = await editorApp.request(
                `/api/v3/organizations/${ORG_ID}/projects/${project.id}/mirrors`,
                {
                    method: "POST",
                    headers: jsonHeaders,
                    body: JSON.stringify({
                        name: "sftp-cn",
                        kind: "ftp",
                        endpoint: "sftp://deploy:TopSecret123!@mirror.example.com:22/pub",
                        publicBaseUrl: "https://mirror.example.com/pub",
                        groupName: "cn",
                    }),
                },
            );
            expect(created.status).toBe(201);
            const createdDto = (
                await created.json()
            ) as {
                id: string;
                endpoint: string | null;
                hasCredentials: boolean;
            };
            expect(createdDto.endpoint).toBe("sftp://mirror.example.com:22/pub");
            expect(createdDto.hasCredentials).toBe(true);
            expect(JSON.stringify(createdDto)).not.toContain("TopSecret123!");

            // Viewer listing mirrors must also never see credentials
            const viewerApp = createTestAdminApp(viewerSession);
            const listed = await viewerApp.request(
                `/api/v3/organizations/${ORG_ID}/projects/${project.id}/mirrors`,
            );
            expect(listed.status).toBe(200);
            const listBody = await listed.text();
            expect(listBody).not.toContain("TopSecret123!");
            expect(listBody).not.toContain("deploy:");

            // Database stores sanitized endpoint + AES-256-GCM ciphertext
            const [dbRow] = await getDb()
                .select()
                .from(storageMirrors)
                .where(eq(storageMirrors.id, createdDto.id))
                .limit(1);
            expect(dbRow?.endpoint).toBe("sftp://mirror.example.com:22/pub");
            expect(dbRow?.endpointCredentialsEncrypted).toMatch(/^enc:v1:/);
            expect(dbRow?.endpointCredentialsEncrypted).not.toContain("TopSecret123!");
        },
    );
});
