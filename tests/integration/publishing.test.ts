import { clearPublicL1Cache } from "@/infrastructure/cache/public-cache";
import { getDb } from "@/infrastructure/db";
import {
    artifacts,
    channels,
    jobs,
    manifestPublications,
    releasePreparations,
    releases,
    signingKeys,
} from "@/infrastructure/db/schema";
import { signManifest } from "@/infrastructure/signing/manifest";
import { claimJob, completeJob } from "@/modules/jobs/service";
import { getPublicManifest } from "@/modules/publishing/public-service";
import {
    createPausePreparation,
    createReleasePreparation,
    deployRelease,
    getPublicationContent,
    listCurrentChannelDeployments,
    listPreparationPublications,
    renewManifestPublication,
    submitManifestSignatures,
    withdrawDeployment,
} from "@/modules/publishing/service";
import { createSigningKey } from "@/modules/signing/service";
import { createPublicApp } from "@/server/public-app";
import { and, desc, eq, sql } from "drizzle-orm";
import { generateKeyPairSync } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { processPrepareManifest } from "../../worker/processors/prepare-manifest";

import {
    addChannel,
    addMember,
    addTarget,
    createOrganization,
    createProject,
    createUser,
    truncateAll,
} from "../helpers/db";

const ORG_ID = "66666666-6666-4666-8666-666666666666";
const PROJECT_ID = "77777777-7777-4777-8777-777777777777";
const OWNER = "publishing_owner";

const ml = generateKeyPairSync("ml-dsa-87");
const rsa = generateKeyPairSync("rsa", { modulusLength: 4096 });
const privateKeys = new Map([
    ["ml-dsa-87", ml.privateKey] as const,
    ["rsa-4096", rsa.privateKey] as const,
]);

async function seed() {
    await createUser({ id: OWNER, name: "Owner", email: "publishing@example.com" });
    await createOrganization({ id: ORG_ID, slug: "publish-org", name: "Publish Org" });
    await addMember({ organizationId: ORG_ID, userId: OWNER, role: "owner" });
    await createProject({
        id: PROJECT_ID,
        organizationId: ORG_ID,
        slug: "publish-project",
        name: "Publish Project",
    });
    const target = await addTarget({
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
        platform: "windows",
        arch: "x64",
        packageFormat: "portable",
        delivery: "direct",
    });
    const channel = await addChannel({
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
        slug: "stable",
        name: "稳定版",
    });
    const [release] = await getDb()
        .insert(releases)
        .values({
            organizationId: ORG_ID,
            projectId: PROJECT_ID,
            version: "1.0.0",
            versionCode: 100,
            notes: "First release",
        })
        .returning();
    const [artifact] = await getDb()
        .insert(artifacts)
        .values({
            organizationId: ORG_ID,
            projectId: PROJECT_ID,
            releaseId: release!.id,
            targetId: target.id,
            fileName: "app.exe",
            objectKey: `published/${PROJECT_ID}/${"a".repeat(64)}/app.exe`,
            declaredSha256: "a".repeat(64),
            verifiedSha256: "a".repeat(64),
            declaredSize: 1024,
            verifiedSize: 1024,
            format: "single_file",
            state: "verified",
            verifiedAt: new Date(),
        })
        .returning();
    await createSigningKey(
        OWNER,
        ORG_ID,
        PROJECT_ID,
        {
            scheme: "ml-dsa-87",
            publicKey: ml.publicKey.export({ type: "spki", format: "pem" }).toString(),
        },
        null,
    );
    await createSigningKey(
        OWNER,
        ORG_ID,
        PROJECT_ID,
        {
            scheme: "rsa-4096",
            publicKey: rsa.publicKey.export({ type: "spki", format: "pem" }).toString(),
        },
        null,
    );
    return { target, channel, release: release!, artifact: artifact! };
}

async function runPrepareJob(preparationId: string) {
    const db = getDb();
    const [job] = await db
        .select()
        .from(jobs)
        .where(and(
            eq(jobs.projectId, PROJECT_ID),
            eq(jobs.kind, "prepare_manifest"),
            sql`${jobs.payload}
            ->>'preparationId' =
            ${preparationId}`,
        ))
        .orderBy(desc(jobs.createdAt))
        .limit(1);
    expect(job).toBeTruthy();
    const claimed = await claimJob({ jobId: job!.id, generation: 1, workerId: "test" });
    expect(claimed).not.toBeNull();
    const result = await processPrepareManifest({
        jobId: job!.id,
        generation: 1,
        workerId: "test",
        projectId: PROJECT_ID,
        organizationId: ORG_ID,
        payload: job!.payload,
    });
    await completeJob({ jobId: job!.id, generation: 1, result });
    return result;
}

async function keys() {
    return getDb()
        .select()
        .from(signingKeys)
        .where(and(eq(signingKeys.projectId, PROJECT_ID), eq(signingKeys.state, "active")));
}

async function signPublication(publicationId: string) {
    const content = await getPublicationContent(OWNER, ORG_ID, PROJECT_ID, publicationId);
    const active = await keys();
    const signatures = active.map((key) => (
        {
            scheme: key.scheme as "ml-dsa-87" | "rsa-4096",
            keyId: key.keyId,
            signature: signManifest({
                bytes: content.bytes,
                scheme: key.scheme as "ml-dsa-87" | "rsa-4096",
                privateKey: privateKeys.get(key.scheme as "ml-dsa-87" | "rsa-4096")!,
            }).toString("base64"),
        }
    ));
    return submitManifestSignatures(
        OWNER,
        ORG_ID,
        PROJECT_ID,
        publicationId,
        signatures,
        null,
    );
}

describe.skipIf(!process.env.S3_ENDPOINT)("publishing integration", () => {
    beforeEach(async () => {
        await truncateAll();
        await seed();
    });

    it("prepares, signs, deploys, renews, and pauses a channel", async () => {
        const db = getDb();
        const prep = await createReleasePreparation(
            OWNER,
            ORG_ID,
            PROJECT_ID,
            (
                await db.select().from(releases).where(eq(releases.projectId, PROJECT_ID)).limit(1)
            )[0]!.id,
            (
                await db.select().from(channels).where(eq(channels.projectId, PROJECT_ID)).limit(1)
            )[0]!.id,
            null,
        );
        const prepared = await runPrepareJob(prep.id);
        const publicationId = String(prepared.publicationId);
        const [awaiting] = await listPreparationPublications(
            OWNER,
            ORG_ID,
            PROJECT_ID,
            prep.id,
        );
        expect(awaiting?.state).toBe("awaiting_signature");
        await signPublication(publicationId);

        const deployment = await deployRelease(
            OWNER,
            ORG_ID,
            PROJECT_ID,
            prep.channelId,
            prep.releaseId!,
            prep.id,
            null,
        );
        expect(deployment.kind).toBe("release");

        const currentDeployments = await listCurrentChannelDeployments(
            OWNER,
            ORG_ID,
            PROJECT_ID,
        );
        expect(currentDeployments).toContainEqual(
            expect.objectContaining({
                channelId: prep.channelId,
                deploymentId: deployment.id,
                kind: "release",
                releaseId: prep.releaseId,
            }),
        );

        const publicApp = createPublicApp();
        const publicResponse = await publicApp.request(
            "/v3/publish-org/publish-project/updates/stable?platform=windows&arch=x64&package_format=portable",
        );
        expect(publicResponse.status).toBe(200);
        expect(publicResponse.headers.get("link")).toContain(".mldsa");
        expect(publicResponse.headers.get("content-digest")).toMatch(/^sha-256=:/);
        const publicBytes = new Uint8Array(await publicResponse.arrayBuffer());
        const publicManifest = await getPublicManifest({
            org: "publish-org",
            project: "publish-project",
            channel: "stable",
            platform: "windows",
            arch: "x64",
            packageFormat: "portable",
        });
        expect(publicBytes).toEqual(publicManifest.bytes);
        const signatureResponse = await publicApp.request(
            `/v3/publish-org/publish-project/manifests/${publicManifest.sha256}.json.mldsa`,
        );
        expect(signatureResponse.status).toBe(200);
        expect((
            await signatureResponse.arrayBuffer()
        ).byteLength).toBeGreaterThan(0);
        const notesResponse = await publicApp.request(
            `/v3/publish-org/publish-project/releases/${prep.releaseId}/notes`,
        );
        expect(notesResponse.status).toBe(200);
        expect((
            (
                await notesResponse.json()
            ) as { notesMarkdown: string }
        ).notesMarkdown).toBe(
            "First release",
        );
        const parsed = JSON.parse(new TextDecoder().decode(publicManifest.bytes)) as {
            schemaVersion: number;
            paused?: boolean;
            target: { packageFormat: string };
            asset: {
                fileName: string;
                format: string;
                releasedAt: string;
                sha256: string;
                downloads: string[];
                patches: unknown[];
            };
        };
        expect(parsed.schemaVersion).toBe(1);
        expect(parsed.target.packageFormat).toBe("portable");
        expect(parsed.asset.fileName).toBe("app.exe");
        expect(parsed.asset.format).toBe("single_file");
        expect(parsed.asset.releasedAt).toBeTruthy();
        expect(parsed.asset.sha256).toBe("a".repeat(64));

        const expiresAt = Date.now() + 30_000;
        await db.update(manifestPublications)
            .set({ expiresAt: new Date(expiresAt) })
            .where(eq(manifestPublications.id, publicationId));
        clearPublicL1Cache();
        const url = "/v3/publish-org/publish-project/updates/stable?platform=windows&arch=x64&package_format=portable";
        const conditional = { headers: { "If-None-Match": publicResponse.headers.get("etag")! } };
        vi.useFakeTimers({ toFake: ["Date"] });
        try {
            vi.setSystemTime(expiresAt - 2_500);
            const current = await publicApp.request(url, conditional);
            expect(current.status).toBe(304);
            expect(current.headers.get("cache-control")).toBe("public, max-age=2, must-revalidate");
            vi.setSystemTime(expiresAt);
            const expired = await publicApp.request(url, conditional);
            expect(expired.status).toBe(503);
            expect(expired.headers.get("cache-control")).toBe("no-store");
            expect(await expired.json()).toMatchObject({ code: "MANIFEST_EXPIRED" });
            const historical = await publicApp.request(
                `/v3/publish-org/publish-project/manifests/${publicManifest.sha256}.json`,
            );
            expect(historical.status).toBe(200);
        } finally {
            vi.useRealTimers();
            await db.update(manifestPublications)
                .set({ expiresAt: new Date(publicManifest.expiresAt) })
                .where(eq(manifestPublications.id, publicationId));
            clearPublicL1Cache();
        }

        const renewed = await renewManifestPublication(
            OWNER,
            ORG_ID,
            PROJECT_ID,
            publicationId,
            null,
        );
        expect(renewed.kind).toBe("renewal");
        await signPublication(renewed.id);
        const afterRenew = await getPublicManifest({
            org: "publish-org",
            project: "publish-project",
            channel: "stable",
            platform: "windows",
            arch: "x64",
            packageFormat: "portable",
        });
        expect(afterRenew.sha256).not.toBe(publicManifest.sha256);
        const refreshed = await publicApp.request(url, conditional);
        expect(refreshed.status).toBe(200);
        expect(refreshed.headers.get("etag")).toBe(`"${afterRenew.sha256}"`);

        const pause = await createPausePreparation(OWNER, ORG_ID, PROJECT_ID, prep.channelId, null);
        await runPrepareJob(pause.id);
        const [pausePublication] = await listPreparationPublications(
            OWNER,
            ORG_ID,
            PROJECT_ID,
            pause.id,
        );
        expect(pausePublication?.state).toBe("awaiting_signature");
        await signPublication(pausePublication!.id);
        await withdrawDeployment(
            OWNER,
            ORG_ID,
            PROJECT_ID,
            deployment.id,
            { pausePreparationId: pause.id, reason: "test pause" },
            null,
        );
        vi.useFakeTimers({ toFake: ["Date"] });
        try {
            vi.setSystemTime(Date.parse(renewed.expiresAt) + 1);
            await expect(withdrawDeployment(
                OWNER,
                ORG_ID,
                PROJECT_ID,
                pause.deploymentId,
                { replacementDeploymentId: deployment.id, reason: "expired replacement" },
                null,
            )).rejects.toMatchObject({ code: "MANIFEST_EXPIRED" });
        } finally {
            vi.useRealTimers();
        }
        const paused = await getPublicManifest({
            org: "publish-org",
            project: "publish-project",
            channel: "stable",
            platform: "windows",
            arch: "x64",
            packageFormat: "portable",
        });
        const pausedManifest = JSON.parse(new TextDecoder().decode(paused.bytes)) as {
            schemaVersion: number;
            paused?: boolean;
            target: { packageFormat: string };
            asset: null;
        };
        expect(pausedManifest.schemaVersion).toBe(1);
        expect(pausedManifest.paused).toBe(true);
        expect(pausedManifest.target.packageFormat).toBe("portable");
        expect(pausedManifest.asset).toBeNull();
    });

    it(
        "rejects forged/missing signatures, enforces signing key state machine, and audits failures",
        async () => {
            const { auditLogs } = await import("@/infrastructure/db/schema");
            const { updateSigningKey } = await import("@/modules/signing/service");
            const db = getDb();
            const [release] = await db.select().from(releases).where(eq(
                releases.projectId,
                PROJECT_ID,
            )).limit(1);
            const [channel] = await db.select().from(channels).where(eq(
                channels.projectId,
                PROJECT_ID,
            )).limit(1);
            const prep = await createReleasePreparation(
                OWNER,
                ORG_ID,
                PROJECT_ID,
                release!.id,
                channel!.id,
                null,
            );
            const prepared = await runPrepareJob(prep.id);
            const publicationId = String(prepared.publicationId);
            const content = await getPublicationContent(OWNER, ORG_ID, PROJECT_ID, publicationId);
            const active = await keys();
            const mlKey = active.find((k) => k.scheme === "ml-dsa-87")!;
            const rsaKey = active.find((k) => k.scheme === "rsa-4096")!;

            const validMlSig = signManifest({
                bytes: content.bytes,
                scheme: "ml-dsa-87",
                privateKey: ml.privateKey,
            }).toString("base64");
            const validRsaSig = signManifest({
                bytes: content.bytes,
                scheme: "rsa-4096",
                privateKey: rsa.privateKey,
            }).toString("base64");

            // 1. Single signature rejected
            await expect(
                submitManifestSignatures(
                    OWNER,
                    ORG_ID,
                    PROJECT_ID,
                    publicationId,
                    [{ scheme: "ml-dsa-87", keyId: mlKey.keyId, signature: validMlSig }],
                    null,
                ),
            ).rejects.toMatchObject({ status: 409, code: "SIGNATURE_REQUIRED" });

            // 2. Forged ML-DSA signature rejected
            await expect(
                submitManifestSignatures(
                    OWNER,
                    ORG_ID,
                    PROJECT_ID,
                    publicationId,
                    [
                        {
                            scheme: "ml-dsa-87",
                            keyId: mlKey.keyId,
                            signature: Buffer.from("forged-mldsa-signature").toString("base64"),
                        },
                        { scheme: "rsa-4096", keyId: rsaKey.keyId, signature: validRsaSig },
                    ],
                    null,
                ),
            ).rejects.toMatchObject({ status: 400, code: "SIGNATURE_INVALID" });

            // 3. Forged RSA signature rejected
            await expect(
                submitManifestSignatures(
                    OWNER,
                    ORG_ID,
                    PROJECT_ID,
                    publicationId,
                    [
                        { scheme: "ml-dsa-87", keyId: mlKey.keyId, signature: validMlSig },
                        {
                            scheme: "rsa-4096",
                            keyId: rsaKey.keyId,
                            signature: Buffer.from("forged-rsa-signature").toString("base64"),
                        },
                    ],
                    null,
                ),
            ).rejects.toMatchObject({ status: 400, code: "SIGNATURE_INVALID" });

            // Failed attempts must be recorded in audit_logs
            const failedAudits = await db
                .select()
                .from(auditLogs)
                .where(
                    and(
                        eq(auditLogs.organizationId, ORG_ID),
                        eq(auditLogs.action, "manifest.signature_verification_failed"),
                    ),
                );
            expect(failedAudits.length).toBeGreaterThanOrEqual(3);

            // 4. Signing key state machine: active -> retired -> revoked; reverse transitions
            // forbidden
            await updateSigningKey(OWNER, ORG_ID, PROJECT_ID, rsaKey.keyId, "retired", null);
            await expect(
                updateSigningKey(OWNER, ORG_ID, PROJECT_ID, rsaKey.keyId, "active", null),
            ).rejects.toMatchObject({ status: 409, code: "SIGNING_KEY_STATE_INVALID" });

            await updateSigningKey(OWNER, ORG_ID, PROJECT_ID, rsaKey.keyId, "revoked", null);
            await expect(
                updateSigningKey(OWNER, ORG_ID, PROJECT_ID, rsaKey.keyId, "active", null),
            ).rejects.toMatchObject({ status: 409, code: "SIGNING_KEY_STATE_INVALID" });
            await expect(
                updateSigningKey(OWNER, ORG_ID, PROJECT_ID, rsaKey.keyId, "retired", null),
            ).rejects.toMatchObject({ status: 409, code: "SIGNING_KEY_STATE_INVALID" });

            // 5. Revoked key cannot sign
            await expect(
                submitManifestSignatures(
                    OWNER,
                    ORG_ID,
                    PROJECT_ID,
                    publicationId,
                    [
                        { scheme: "ml-dsa-87", keyId: mlKey.keyId, signature: validMlSig },
                        { scheme: "rsa-4096", keyId: rsaKey.keyId, signature: validRsaSig },
                    ],
                    null,
                ),
            ).rejects.toMatchObject({ status: 409, code: "SIGNING_KEY_REVOKED" });
        },
    );

    it(
        "enforces stale preparation, required mirror gate, missing signature 503, audit log API, and /v3/ready + CORS",
        async () => {
            const {
                objectSignatures,
                storageMirrors,
            } = await import("@/infrastructure/db/schema");
            const { createTestAdminApp, makeSession } = await import("../helpers/app");
            const db = getDb();
            const [release] = await db.select().from(releases).where(eq(
                releases.projectId,
                PROJECT_ID,
            )).limit(1);
            const [channel] = await db.select().from(channels).where(eq(
                channels.projectId,
                PROJECT_ID,
            )).limit(1);

            // Add a required mirror whose state is not ready -> blocks deploy
            const [mirror] = await db
                .insert(storageMirrors)
                .values({
                    organizationId: ORG_ID,
                    projectId: PROJECT_ID,
                    name: "required-cn",
                    kind: "http",
                    publicBaseUrl: "https://mirror.example.com",
                    groupName: "cn",
                    required: true,
                })
                .returning();

            const prep = await createReleasePreparation(
                OWNER,
                ORG_ID,
                PROJECT_ID,
                release!.id,
                channel!.id,
                null,
            );
            await expect(runPrepareJob(prep.id)).rejects.toMatchObject({ code: "MIRROR_NOT_READY" });

            // Mark mirror non-required and prepare cleanly
            await db
                .update(storageMirrors)
                .set({ required: false })
                .where(eq(storageMirrors.id, mirror!.id));
            const [jobRow] = await db
                .select()
                .from(jobs)
                .where(and(eq(jobs.projectId, PROJECT_ID), eq(jobs.kind, "prepare_manifest")))
                .orderBy(desc(jobs.createdAt))
                .limit(1);
            const prepared = await processPrepareManifest({
                jobId: jobRow!.id,
                generation: 1,
                workerId: "test",
                projectId: PROJECT_ID,
                organizationId: ORG_ID,
                payload: jobRow!.payload,
            });
            await completeJob({ jobId: jobRow!.id, generation: 1, result: prepared });
            let publicationId = String(prepared.publicationId);
            await signPublication(publicationId);

            // Bump channel revision to simulate concurrent deploy -> PREPARATION_STALE
            await db
                .update(channels)
                .set({ revision: channel!.revision + 1 })
                .where(eq(channels.id, channel!.id));

            await expect(
                deployRelease(
                    OWNER,
                    ORG_ID,
                    PROJECT_ID,
                    prep.channelId,
                    prep.releaseId!,
                    prep.id,
                    null,
                ),
            ).rejects.toMatchObject({ status: 409, code: "PREPARATION_STALE" });

            // Stale preparation state must be persisted (not rolled back by the thrown error)
            const [staleRow] = await db
                .select({
                    state: releasePreparations.state,
                    errorCode: releasePreparations.errorCode,
                })
                .from(releasePreparations)
                .where(eq(releasePreparations.id, prep.id))
                .limit(1);
            expect(staleRow).toEqual({ state: "stale", errorCode: "PREPARATION_STALE" });

            // Re-prepare against the new channel revision and deploy cleanly
            const freshPrep = await createReleasePreparation(
                OWNER,
                ORG_ID,
                PROJECT_ID,
                release!.id,
                channel!.id,
                null,
            );
            const freshPrepared = await runPrepareJob(freshPrep.id);
            publicationId = String(freshPrepared.publicationId);
            await signPublication(publicationId);
            await deployRelease(
                OWNER,
                ORG_ID,
                PROJECT_ID,
                freshPrep.channelId,
                freshPrep.releaseId!,
                freshPrep.id,
                null,
            );

            // Verify /v3/ready and CORS exposed headers
            const publicApp = createPublicApp();
            const readyRes = await publicApp.request("/v3/ready");
            expect(readyRes.status).toBe(200);
            const readyJson = (
                await readyRes.json()
            ) as {
                status: string;
                checks: { postgres: string };
            };
            expect(readyJson.status).toBe("ready");
            expect(readyJson.checks.postgres).toBe("ok");

            const corsRes = await publicApp.request(
                "/v3/publish-org/publish-project/updates/stable?platform=windows&arch=x64&package_format=portable",
                { headers: { Origin: "https://client.example.com" } },
            );
            expect(corsRes.status).toBe(200);
            const exposed = corsRes.headers.get("access-control-expose-headers") ?? "";
            expect(exposed).toContain("Content-Digest");
            expect(exposed).toContain("Link");

            // Deleting detached signature on verified publication must return 503
            // SIGNATURE_UNAVAILABLE (not 404)
            const manifest = await getPublicManifest({
                org: "publish-org",
                project: "publish-project",
                channel: "stable",
                platform: "windows",
                arch: "x64",
                packageFormat: "portable",
            });
            await db
                .delete(objectSignatures)
                .where(
                    and(
                        eq(objectSignatures.publicationId, publicationId),
                        eq(objectSignatures.scheme, "ml-dsa-87"),
                    ),
                );
            const missingSigRes = await publicApp.request(
                `/v3/publish-org/publish-project/manifests/${manifest.sha256}.json.mldsa`,
            );
            expect(missingSigRes.status).toBe(503);
            const missingSigBody = (
                await missingSigRes.json()
            ) as { code: string };
            expect(missingSigBody.code).toBe("SIGNATURE_UNAVAILABLE");

            // Audit log query API returns organization records and enforces cross-tenant isolation
            const ownerApp = createTestAdminApp(
                makeSession({ userId: OWNER, name: "Owner", email: "publishing@example.com" }),
            );
            const auditRes = await ownerApp.request(
                `/api/v3/organizations/${ORG_ID}/audit-logs?action=deployment.created&limit=10`,
            );
            expect(auditRes.status).toBe(200);
            const auditData = (
                await auditRes.json()
            ) as { items: Array<{ action: string }> };
            expect(auditData.items.length).toBeGreaterThanOrEqual(1);
            expect(auditData.items.every((item) => item.action
                                                   === "deployment.created")).toBe(true);

            // Unrelated user gets 404 (no existence leak)
            await createUser({
                id: "outsider_user",
                name: "Outsider",
                email: "outsider@example.com",
            });
            const outsiderApp = createTestAdminApp(
                makeSession({
                    userId: "outsider_user",
                    name: "Outsider",
                    email: "outsider@example.com",
                }),
            );
            const outsiderRes = await outsiderApp.request(
                `/api/v3/organizations/${ORG_ID}/audit-logs`,
            );
            expect(outsiderRes.status).toBe(404);
        },
    );
});
