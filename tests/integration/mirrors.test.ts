import * as runtime from "@/infrastructure/config";
import { getDb } from "@/infrastructure/db";
import {
    artifacts,
    automationPlans,
    jobs,
    objectMirrorStates,
    organizationMembers,
    releases,
} from "@/infrastructure/db/schema";
import {
    activateDistribution,
    prepareMirrorsForIndex,
} from "@/modules/automation/distribution-worker";
import { sha256 } from "@/modules/automation/protocol";
import {
    cancelJob,
    claimJob,
    completeJob,
    failJob,
    recoverStaleJobs,
    retryJob,
} from "@/modules/jobs/service";
import { updateStorageMirror } from "@/modules/mirrors/service";
import { resyncArtifactMirror } from "@/modules/releases/service";
import {
    enqueueMirrorSync,
    retryDueMirrorStates,
    syncObjectToMirror,
} from "@/modules/mirrors/sync";
import { eq } from "drizzle-orm";
import { createHash, randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createTestAdminApp, jsonHeaders, makeSession } from "../helpers/app";
import {
    addChannel,
    addMember,
    addMirror,
    addTarget,
    createOrganization,
    createProject,
    createUser,
    truncateAll,
} from "../helpers/db";
import { seedDistribution } from "../helpers/distribution";

async function transfer(objectKey: string, mirrorId: string, generation = 1) {
    const [job] = (await getDb().select().from(jobs)).filter(
        (j) => j.payload.objectKey === objectKey && j.payload.mirrorId === mirrorId,
    );
    const lease = { jobId: job!.id, generation, workerId: "test" };
    expect(await claimJob(lease)).not.toBeNull();
    try {
        await syncObjectToMirror({ objectKey, mirrorId, ...lease });
        expect(await completeJob(lease)).toBe(true);
    } catch (error) {
        await failJob({
            ...lease,
            errorCode: "ERROR",
            errorMessage: String(error),
            retryable: true,
        });
        throw error;
    }
}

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
        const object = {
            ...scope,
            objectKey: "test.bin",
            objectSize: 8,
            objectSha256: "a".repeat(64),
        };
        const db = getDb();
        await enqueueMirrorSync(db, object);
        const second = await addMirror({ ...scope, name: "second" });
        await enqueueMirrorSync(db, object);
        const rows = await db.select({ payload: jobs.payload }).from(jobs);
        expect(rows.map((row) => row.payload.mirrorId).sort()).toEqual(
            [first.id, second.id].sort(),
        );
    });

    it("rolls back mirror reservations when the project exceeds its pending byte allowance", async () => {
        const project = await createProject({ organizationId: ORG_ID, slug: "bytes" });
        const scope = { organizationId: ORG_ID, projectId: project.id };
        await addMirror({ ...scope, name: "first" });
        await addMirror({ ...scope, name: "second" });
        const config = runtime.getConfig();
        const limits = vi.spyOn(runtime, "getConfig").mockReturnValue({
            ...config,
            project: { ...config.project, maxPendingJobSize: 7 },
        });
        try {
            await expect(
                enqueueMirrorSync(getDb(), {
                    ...scope,
                    objectKey: "example.bin",
                    objectSize: 4,
                    objectSha256: sha256("data"),
                }),
            ).rejects.toMatchObject({ status: 429 });
            expect(await getDb().select().from(jobs)).toHaveLength(0);
            expect(await getDb().select().from(objectMirrorStates)).toHaveLength(0);
        } finally {
            limits.mockRestore();
        }
    });

    it("stops a queued manual transfer when the editor no longer has access", async () => {
        const project = await createProject({ organizationId: ORG_ID, slug: "manual" });
        const scope = { organizationId: ORG_ID, projectId: project.id };
        const mirror = await addMirror({ ...scope, name: "manual" });
        await enqueueMirrorSync(getDb(), {
            ...scope,
            objectKey: "example.bin",
            objectSize: 4,
            objectSha256: sha256("data"),
            createdBy: EDITOR,
        });
        await getDb()
            .update(organizationMembers)
            .set({ disabledAt: new Date() })
            .where(eq(organizationMembers.userId, EDITOR));
        await expect(transfer("example.bin", mirror.id)).rejects.toThrow("MIRROR_APPROVAL_REVOKED");
    });

    it("coalesces simultaneous resync clicks without replacing an active lease", async () => {
        const db = getDb();
        const project = await createProject({ organizationId: ORG_ID, slug: "resync" });
        const scope = { organizationId: ORG_ID, projectId: project.id };
        const mirror = await addMirror({ ...scope, name: "resync" });
        const target = await addTarget({
            ...scope,
            platform: "windows",
            arch: "x64",
            packageFormat: "portable",
        });
        const releaseId = randomUUID();
        const artifactId = randomUUID();
        await db
            .insert(releases)
            .values({ ...scope, id: releaseId, version: "1.2.3", versionCode: 123 });
        await db.insert(artifacts).values({
            ...scope,
            id: artifactId,
            releaseId,
            targetId: target.id,
            format: "single_file",
            fileName: "example.exe",
            objectKey: "example.exe",
            size: 4,
            sha256: sha256("data"),
        });
        const submit = () =>
            resyncArtifactMirror(
                EDITOR,
                ORG_ID,
                project.id,
                releaseId,
                artifactId,
                mirror.id,
                null,
            );
        const [first, second] = await Promise.all([submit(), submit()]);
        expect(first.id).toBe(second.id);
        const lease = { jobId: first.id, generation: 1, workerId: "test" };
        await claimJob(lease);
        expect(await submit()).toMatchObject({ id: first.id, state: "running" });
        expect(await db.select().from(objectMirrorStates)).toMatchObject([
            { generation: 1, jobId: first.id },
        ]);
        expect(await db.select().from(jobs)).toHaveLength(1);
    });

    it("cancels queued transfers on disable and schedules a fresh check on enable", async () => {
        const project = await createProject({ organizationId: ORG_ID, slug: "paused-mirror" });
        const scope = { organizationId: ORG_ID, projectId: project.id };
        const mirror = await addMirror({
            ...scope,
            name: "edge",
            publicBaseUrl: "https://1.1.1.1",
        });
        const db = getDb();
        const objectKey = "app.bin";
        await enqueueMirrorSync(db, {
            ...scope,
            objectKey,
            objectSize: 4,
            objectSha256: sha256("data"),
        });
        const setEnabled = (enabled: boolean) =>
            updateStorageMirror(EDITOR, ORG_ID, project.id, mirror.id, { enabled }, null);
        const get = async () => (await db.select().from(objectMirrorStates))[0];
        await setEnabled(false);
        expect(await get()).toMatchObject({ state: "cancelled", nextRetryAt: null });
        expect(await retryDueMirrorStates()).toBe(0);
        await setEnabled(true);
        expect(await retryDueMirrorStates()).toBe(1);
        expect(await get()).toMatchObject({ state: "pending", attempts: 0, verifiedAt: null });
    });

    it("checks bytes on required mirrors and rechecks after changing the root URL", async () => {
        const project = await createProject({ organizationId: ORG_ID, slug: "checked-mirror" });
        const scope = { organizationId: ORG_ID, projectId: project.id };
        const mirror = await addMirror({
            ...scope,
            name: "edge",
            publicBaseUrl: "https://1.1.1.1",
            required: true,
        });
        const objectKey = "test.bin";
        const objectSha256 = createHash("sha256").update("good").digest("hex");
        await enqueueMirrorSync(getDb(), { ...scope, objectKey, objectSize: 4, objectSha256 });
        vi.stubGlobal(
            "fetch",
            vi
                .fn()
                .mockResolvedValueOnce(new Response("oops"))
                .mockResolvedValueOnce(new Response("good")),
        );
        const status = async () => (await getDb().select().from(objectMirrorStates))[0]!;
        try {
            await expect(transfer(objectKey, mirror.id)).rejects.toThrow(
                "MIRROR_HTTP_HASH_MISMATCH",
            );
            await getDb()
                .update(objectMirrorStates)
                .set({ nextRetryAt: new Date(0) });
            expect(await retryDueMirrorStates()).toBe(0);
            await transfer(objectKey, mirror.id, 2);
            expect(await status()).toMatchObject({ state: "ready", remoteSha256: objectSha256 });
            await updateStorageMirror(
                EDITOR,
                ORG_ID,
                project.id,
                mirror.id,
                { publicBaseUrl: "https://new.example.org" },
                null,
            );
            expect(await status()).toMatchObject({
                state: "failed",
                remoteSha256: null,
                attempts: 0,
            });
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it.each([true, false])(
        "waits for a checked mirror before indexing (required %s)",
        async (required) => {
            const db = getDb();
            const project = await createProject({ organizationId: ORG_ID, slug: "mirror-index" });
            const scope = { organizationId: ORG_ID, projectId: project.id };
            const target = await addTarget({
                ...scope,
                platform: "windows",
                arch: "x64",
                packageFormat: "portable",
            });
            const channel = await addChannel({ ...scope, slug: "stable" });
            const first = await addMirror({
                ...scope,
                name: "main",
                publicBaseUrl: "https://1.1.1.1/public",
                required,
                priority: 50,
            });
            const second = await addMirror({
                ...scope,
                name: "edge",
                publicBaseUrl: "https://1.1.1.1/edge",
                priority: 10,
            });
            const releaseId = randomUUID();
            await db
                .insert(releases)
                .values({ ...scope, id: releaseId, version: "1.2.3", versionCode: 123 });
            const digest = sha256("data");
            const objectKey = `automation/${project.id}/${digest}/app.exe`;
            const { plan, settings } = await seedDistribution({
                ...scope,
                releaseId,
                targetId: target.id,
                channelId: channel.id,
                objectKey,
                file: {
                    name: "app.exe",
                    bytes: 4,
                    sha256: digest,
                    publish: false,
                    target: {
                        platform: "windows",
                        arch: "x64",
                        packageFormat: "portable",
                        format: "single_file",
                    },
                },
            });
            expect(await prepareMirrorsForIndex(plan, settings)).toBeNull();
            if (!required) {
                await db.update(objectMirrorStates).set({ updatedAt: new Date(0) });
                expect(await prepareMirrorsForIndex(plan, settings)).toEqual({});
            }
            vi.stubGlobal(
                "fetch",
                vi.fn(async () => new Response("data")),
            );
            try {
                await transfer(objectKey, first.id);
                expect(await prepareMirrorsForIndex(plan, settings)).toEqual({
                    "app.exe": [`${first.publicBaseUrl}/${objectKey}`],
                });
                await transfer(objectKey, second.id);
                const mirrors = await prepareMirrorsForIndex(plan, settings);
                expect(mirrors).toEqual({
                    "app.exe": [
                        `${second.publicBaseUrl}/${objectKey}`,
                        `${first.publicBaseUrl}/${objectKey}`,
                    ],
                });
                const indexBytes = JSON.stringify({
                    targets: [
                        {
                            name: "app.exe",
                            mirrors: mirrors!["app.exe"],
                        },
                    ],
                });
                const [prepared] = await db
                    .update(automationPlans)
                    .set({ indexBytes, indexSha: sha256(indexBytes) })
                    .where(eq(automationPlans.id, plan.id))
                    .returning();
                await updateStorageMirror(
                    EDITOR,
                    ORG_ID,
                    project.id,
                    first.id,
                    { publicBaseUrl: "https://new.example.org" },
                    null,
                );
                await expect(
                    getDb().transaction((tx) => activateDistribution(tx, prepared!, settings)),
                ).rejects.toThrow("镜像");
            } finally {
                vi.unstubAllGlobals();
            }
        },
    );

    it("recovers interrupted transfers and ignores results from older generations", async () => {
        const db = getDb();
        const project = await createProject({ organizationId: ORG_ID, slug: "recovered" });
        const scope = { organizationId: ORG_ID, projectId: project.id };
        const mirror = await addMirror({
            ...scope,
            name: "edge",
            publicBaseUrl: "https://1.1.1.1",
            required: true,
        });
        const objectKey = "app.zip";
        await enqueueMirrorSync(db, {
            ...scope,
            objectKey,
            objectSize: 4,
            objectSha256: sha256("data"),
        });
        const [job] = await db.select().from(jobs);
        const ref = { jobId: job!.id, projectId: project.id };
        await cancelJob(ref);
        expect(await db.select().from(objectMirrorStates)).toMatchObject([{ state: "cancelled" }]);
        await retryJob(ref);
        const stalled = Promise.withResolvers<Response>();
        const started = Promise.withResolvers<void>();
        const fetch = vi
            .fn()
            .mockImplementationOnce(() => {
                started.resolve();
                return stalled.promise;
            })
            .mockResolvedValueOnce(new Response("data"));
        vi.stubGlobal("fetch", fetch);
        try {
            const old = transfer(objectKey, mirror.id, 2);
            await started.promise;
            await db.update(jobs).set({ leaseExpiresAt: new Date(0) });
            expect(await recoverStaleJobs()).toBe(1);
            const recovered = { ...ref, generation: 3, workerId: "next" };
            expect(await claimJob(recovered)).not.toBeNull();
            await syncObjectToMirror({ objectKey, mirrorId: mirror.id, ...recovered });
            await db.update(jobs).set({ leaseExpiresAt: new Date(0) });
            expect(await recoverStaleJobs()).toBe(1);
            await transfer(objectKey, mirror.id, 4);
            expect(fetch).toHaveBeenCalledTimes(2);
            stalled.resolve(new Response("bad!"));
            await expect(old).rejects.toThrow();
            expect(await db.select().from(objectMirrorStates)).toMatchObject([
                { state: "ready", remoteSha256: sha256("data") },
            ]);
            expect(await db.select().from(jobs)).toMatchObject([{ state: "succeeded" }]);
        } finally {
            vi.unstubAllGlobals();
        }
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
        const mirror = (await created.json()) as { publicBaseUrl: string; required: boolean };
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

    it("encrypts FTPS/SFTP endpoint credentials at rest and never leaks them to API callers", async () => {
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
        const createdDto = (await created.json()) as {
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
    });
});
