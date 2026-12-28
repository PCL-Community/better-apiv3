import { getDb } from "@/infrastructure/db";
import {
    automationChannels,
    automationFiles,
    automationPendingObjects,
    automationPlans,
    objectMirrorStates,
    releases,
    repoPackages,
    sparklePublications,
} from "@/infrastructure/db/schema";
import { getMetrics } from "@/infrastructure/metrics";
import * as storage from "@/infrastructure/storage/s3";
import { headType, scheduledVersion, sha256 } from "@/modules/automation/protocol";
import { unsignedNightly } from "@/modules/automation/signing";
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanupNightlies } from "../../worker/processors/cleanup-nightly";
import { scanChannelHeadExpiries } from "../../worker/processors/maintenance";
import {
    addChannel,
    addMirror,
    addTarget,
    createOrganization,
    createProject,
    truncateAll,
} from "../helpers/db";

const organizationId = randomUUID();
const projectId = randomUUID();
const channelId = randomUUID();
const project = { organizationId, projectId };
const expired = new Date(Date.now() - 86400000).toISOString();
const valid = new Date(Date.now() + 86400000).toISOString();

async function seed(
    number: number,
    options: {
        state?: "published" | "failed" | "cancelled" | "building";
        key?: string;
        valid?: boolean;
        github?: boolean;
    } = {},
) {
    const db = getDb();
    const id = randomUUID();
    const commit = sha256(String(number)).slice(0, 40);
    const objectKey = options.key ?? `automation/${projectId}/${commit.padStart(64, "a")}/app.zip`;
    const state = options.state ?? "published";
    const published = state === "published";
    const date = new Date(Date.UTC(2025, 1, number));
    const expiresAt = options.valid ? valid : expired;
    await db.insert(releases).values({
        ...project,
        id,
        ...scheduledVersion({ base: "1.0.0", code: 1 }, "nightly", commit),
        versionCommit: commit,
        state: published ? "ready" : "failed",
    });
    await db.insert(automationPlans).values({
        id,
        channelId,
        revision: 1,
        state,
        createdAt: date,
        approval: JSON.stringify({ mode: "scheduled", publishGithub: !!options.github, expiresAt }),
        scheduledCommit: published ? commit : null,
        publishedAt: published ? date : null,
        head: published ? JSON.stringify({ expiresAt, releaseId: id }) : null,
    });
    await db.insert(automationFiles).values({
        planId: id,
        name: "app.zip",
        size: 42,
        metadata: "{}",
        token: "fixture",
        objectKey,
    });
    return { id, objectKey };
}

describe("scheduled release maintenance", () => {
    beforeEach(async () => {
        await truncateAll();
        await createOrganization({ id: organizationId, slug: "retention", name: "Retention" });
        await createProject({ id: projectId, organizationId, slug: "nightly" });
        await addChannel({ ...project, id: channelId, slug: "nightly" });
        await getDb()
            .insert(automationChannels)
            .values({
                channelId,
                settings: {
                    retention: 2,
                    repository: "demo/repo",
                    repositoryId: 1,
                    ref: "dev",
                    workflow: "release.yml",
                    reusableWorkflows: [],
                    epoch: 1,
                    policyVersion: 1,
                    keys: [],
                    signerTokenHashes: [],
                    approvalKeys: [],
                    targetIds: [],
                    lifetimeHours: 48,
                    renewHours: 12,
                    enabled: true,
                    github: null,
                    schedule: {
                        cron: "0 0 * * *",
                        timezone: "UTC",
                        versionFile: "version.json",
                        basePointer: "/base",
                        codePointer: "/code",
                        suffix: "nightly",
                    },
                },
            });
        vi.spyOn(storage, "isStorageConfigured").mockReturnValue(true);
        vi.spyOn(storage, "getStorageBucket").mockReturnValue("test-distribution");
        vi.spyOn(storage, "deleteObject").mockResolvedValue(undefined);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("monitors the signed head served during renewal, even while the next head is pending", async () => {
        const db = getDb();
        const current = await seed(1);
        const now = Date.now();
        vi.spyOn(Date, "now").mockReturnValue(now);
        const expiresAt = new Date(now + 8 * 3600000).toISOString();
        const payload = Buffer.from(JSON.stringify({ expiresAt })).toString("base64");
        await db
            .update(automationChannels)
            .set({
                currentId: current.id,
                signedHead: { payloadType: headType, payload, signatures: [] },
                renewAt: null,
            })
            .where(eq(automationChannels.channelId, channelId));
        await db
            .update(automationPlans)
            .set({
                state: "signing",
                head: JSON.stringify({ expiresAt: valid }),
            })
            .where(eq(automationPlans.id, current.id));

        await scanChannelHeadExpiries();
        const output = getMetrics().render();
        const labels = '{channel="nightly",organization="retention",project="nightly"}';
        expect(output).toContain(`apiv3_channel_head_seconds_until_expiry${labels} 28800`);
        expect(output).toContain(`apiv3_channel_head_renewal_window_seconds${labels} 43200`);
    });

    it("retains valid heads, current release and the newest successes while pruning expired failures", async () => {
        const current = await seed(1);
        await getDb()
            .update(automationChannels)
            .set({ currentId: current.id })
            .where(eq(automationChannels.channelId, channelId));
        const shared = await seed(2);
        await seed(3, { valid: true });
        const stale = await seed(4);
        await seed(5, { key: shared.objectKey });
        await seed(6);
        const failed = await seed(7, { state: "failed" });
        await seed(8, { state: "failed", valid: true });
        await seed(9, { state: "cancelled", github: true });
        expect(await cleanupNightlies()).toEqual({ releases: 3, objects: 2 });
        expect(vi.mocked(storage.deleteObject).mock.calls.map(([arg]) => arg)).toEqual([
            { bucket: "test-distribution", key: stale.objectKey },
            { bucket: "test-distribution", key: failed.objectKey },
        ]);
        expect(await cleanupNightlies()).toEqual({ releases: 0, objects: 0 });
    });

    it("does not remove bytes while another workflow can be uploading the same key", async () => {
        await seed(1);
        await seed(2);
        await seed(3);
        await seed(4, { state: "building" });
        expect(await cleanupNightlies()).toEqual({ releases: 0, objects: 0 });
        expect(storage.deleteObject).not.toHaveBeenCalled();
    });

    it("reclaims abandoned uploads without touching a shared key or an in-flight PUT", async () => {
        const db = getDb();
        const shared = await seed(1);
        const uploading = `automation/${projectId}/${"a".repeat(64)}/app.exe`;
        const abandoned = `automation/${projectId}/${"b".repeat(64)}/app.exe`;
        const [claim] = await db
            .insert(automationPendingObjects)
            .values(
                [uploading, uploading, abandoned, shared.objectKey].map((objectKey) => ({
                    projectId,
                    objectKey,
                    size: 42,
                })),
            )
            .returning();
        await db.transaction(async (tx) => {
            await tx
                .select()
                .from(automationPendingObjects)
                .where(eq(automationPendingObjects.id, claim!.id))
                .for("update");
            await cleanupNightlies();
            expect(storage.deleteObject).toHaveBeenCalledExactlyOnceWith({
                bucket: "test-distribution",
                key: abandoned,
            });
        });
        await cleanupNightlies();
        expect(vi.mocked(storage.deleteObject).mock.calls.map(([arg]) => arg.key)).toEqual([
            abandoned,
            uploading,
        ]);
        expect(await db.select().from(automationPendingObjects)).toHaveLength(0);
    });

    it("clears local mirror tracking only after the last release drops its reference", async () => {
        const db = getDb();
        const stale = await seed(1);
        const shared = await seed(2);
        await seed(3, { key: shared.objectKey });
        await seed(4);
        const mirror = await addMirror({ ...project, name: "cdn" });
        await db.insert(objectMirrorStates).values(
            [stale, shared].map(({ objectKey }) => ({
                ...project,
                objectKey,
                mirrorId: mirror.id,
                objectSize: 42,
                objectSha256: "a".repeat(64),
                state: "ready" as const,
                verifiedAt: new Date(),
                remotePath: objectKey,
            })),
        );
        expect(await cleanupNightlies()).toEqual({ releases: 2, objects: 1 });
        expect(storage.deleteObject).toHaveBeenCalledExactlyOnceWith({
            bucket: "test-distribution",
            key: stale.objectKey,
        });
        const remaining = await db
            .select({ key: objectMirrorStates.objectKey })
            .from(objectMirrorStates);
        expect(remaining).toEqual([{ key: shared.objectKey }]);
    });

    it.each(["verified", "rejected"])(
        "reclaims an unpublished %s package after authorisation expires",
        async (state) => {
            const db = getDb();
            const expired = await seed(1, { state: "failed" });
            const pending = await seed(2, { state: "failed", valid: true });
            const linux = await addTarget({
                ...project,
                delivery: "package_repo",
                platform: "linux",
                arch: "x64",
                packageFormat: "deb",
            });
            for (const pkg of [expired, pending]) {
                await db.insert(repoPackages).values({
                    ...project,
                    releaseId: pkg.id,
                    targetId: linux.id,
                    format: "apt",
                    repoArch: "amd64",
                    fileName: "app.deb",
                    declaredSize: 42,
                    declaredSha256: "a".repeat(64),
                    objectKey: pkg.objectKey,
                    state,
                });
            }
            expect(await cleanupNightlies()).toEqual({ releases: 1, objects: 1 });
            expect(storage.deleteObject).toHaveBeenCalledExactlyOnceWith({
                bucket: "test-distribution",
                key: expired.objectKey,
            });
            expect(await db.select().from(repoPackages)).toMatchObject([{ releaseId: pending.id }]);
        },
    );

    it("keeps active mirror transfers, package repository and unexpired Appcast references", async () => {
        const db = getDb();
        const mirrored = await seed(1);
        const mirror = await addMirror({ ...project, name: "cdn" });
        await db.insert(objectMirrorStates).values({
            ...project,
            objectKey: mirrored.objectKey,
            mirrorId: mirror.id,
            objectSize: 42,
            objectSha256: "a".repeat(64),
            state: "syncing",
        });
        const pkg = await seed(2);
        const linux = await addTarget({
            ...project,
            delivery: "package_repo",
            platform: "linux",
            arch: "x64",
            packageFormat: "deb",
        });
        await db.insert(repoPackages).values({
            ...project,
            releaseId: pkg.id,
            targetId: linux.id,
            format: "apt",
            repoArch: "amd64",
            fileName: "app.deb",
            declaredSize: 42,
            declaredSha256: "a".repeat(64),
            objectKey: pkg.objectKey,
            state: "verified",
        });
        const mac = await seed(3);
        const target = await addTarget({
            ...project,
            platform: "macos",
            arch: "arm64",
            packageFormat: "macos-app",
        });
        await db.insert(sparklePublications).values({
            ...project,
            channelId,
            targetId: target.id,
            releaseId: mac.id,
            deploymentSequence: 1,
            publicationSequence: 1,
            objectKey: "appcast.xml",
            sha256: "c".repeat(64),
            signaturePolicySnapshot: {},
            expiresAt: new Date(valid),
            state: "verified",
        });
        await seed(4);
        await seed(5);
        expect(await cleanupNightlies()).toEqual({ releases: 0, objects: 0 });
        expect(storage.deleteObject).not.toHaveBeenCalled();
    });

    it("preserves a receipt only for an unsigned Nightly after deleting expired files", async () => {
        const db = getDb();
        const [channel] = await db.select().from(automationChannels);
        const lost = await seed(1, { state: "failed" });
        const partial = await seed(2, { state: "cancelled" });
        const head = JSON.stringify({ releaseId: lost.id, expiresAt: expired });
        await db.update(automationPlans).set({ head }).where(eq(automationPlans.id, lost.id));
        await db
            .update(automationPlans)
            .set({
                head: JSON.stringify({ releaseId: partial.id, expiresAt: expired }),
                signatures: [{ keyid: "a".repeat(64), sig: "AAAA" }],
            })
            .where(eq(automationPlans.id, partial.id));
        expect(await cleanupNightlies()).toEqual({ releases: 2, objects: 2 });
        expect(await unsignedNightly(channel!, lost.id)).toEqual({
            id: lost.id,
            digest: sha256(head),
            commit: sha256("1").slice(0, 40),
        });
        expect(await unsignedNightly(channel!, partial.id)).toBeNull();
    });

    it("retries only failed deletions after committing the release removal", async () => {
        const stale = await seed(1);
        await seed(2);
        await seed(3);
        const db = getDb();
        await db.insert(automationFiles).values({
            planId: stale.id,
            name: "extra",
            size: 91,
            metadata: "{}",
            token: "extra",
            objectKey: `automation/${projectId}/${"b".repeat(64)}/extra`,
        });
        const remove = vi.mocked(storage.deleteObject);
        remove.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("unavailable"));
        expect(await cleanupNightlies()).toEqual({ releases: 1, objects: 1 });
        expect(await db.select().from(releases).where(eq(releases.id, stale.id))).toHaveLength(0);
        const failed = remove.mock.calls[1]![0].key;
        expect(await db.select().from(automationPendingObjects)).toMatchObject([
            {
                objectKey: failed,
                size: failed === stale.objectKey ? 42 : 91,
            },
        ]);
        await cleanupNightlies();
        expect(remove).toHaveBeenCalledTimes(3);
        expect(remove.mock.calls[2]![0].key).toBe(failed);
        expect(await db.select().from(automationPendingObjects)).toHaveLength(0);
    });

    it.each([
        [12, 1],
        [1, 12],
    ])("uses the live %i hour renewal window until cutover", async (live, pending) => {
        const db = getDb();
        const [row] = await db.select().from(automationChannels);
        const payload = Buffer.from(JSON.stringify({ expiresAt: valid })).toString("base64");
        const settings = { ...row!.settings, policyVersion: 2, renewHours: pending };
        await db.update(automationChannels).set({
            settings,
            liveSettings: { ...row!.settings, renewHours: live },
            signedHead: { payloadType: headType, payload, signatures: [] },
        });
        const checkWindow = async (hours: number) => {
            await scanChannelHeadExpiries();
            expect(getMetrics().render()).toContain(
                `apiv3_channel_head_renewal_window_seconds{channel="nightly",organization="retention",project="nightly"} ${
                    hours * 3600
                }`,
            );
        };
        await checkWindow(live);
        await db.update(automationChannels).set({ liveSettings: settings });
        await checkWindow(pending);
    });
});
