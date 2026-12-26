import { clearPublicL1Cache } from "@/infrastructure/cache/public-cache";
import { getDb } from "@/infrastructure/db";
import { jobs, releases, repoPackages, repoPublications } from "@/infrastructure/db/schema";
import { encodeOpenPgpArmor, inspectOpenPgpPublicKey } from "@/infrastructure/signing/openpgp";
import { repoPackageKey } from "@/infrastructure/storage/keys";
import * as storage from "@/infrastructure/storage/s3";
import { getStagingBucket, putObject } from "@/infrastructure/storage/s3";
import { createJob } from "@/modules/jobs/service";
import {
    addChannelRepoPackage,
    createRepoPackage,
    getRepoPublicationUnsignedContent,
    listChannelRepoPointers,
    listRepoPublications,
    submitRepoSignatures,
    upsertRepoConfig,
} from "@/modules/repositories/service";
import { createSigningKey } from "@/modules/signing/service";
import { cleanupOrphanStagingObjects } from "@/modules/uploads/service";
import { createPublicApp } from "@/server/public-app";
import { and, desc, eq } from "drizzle-orm";
import { createHash, randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { processBuildRepoSnapshot } from "../../worker/processors/build-repo-snapshot";
import { cleanupRetiredRepoObjects } from "../../worker/processors/maintenance";
import { processVerifyRepoPackage } from "../../worker/processors/verify-repo-package";
import {
    addChannel,
    addMember,
    addTarget,
    createOrganization,
    createProject,
    createUser,
    truncateAll,
} from "../helpers/db";

const ORG_ID = "77777777-7777-4777-8777-777777777771";
const PROJECT_ID = "77777777-7777-4777-8777-777777777772";
const OWNER = "repo_owner";

function newFormatPacket(tag: number, body: Buffer): Buffer {
    const header = 0xc0 | (
        tag & 0x3f
    );
    if (body.length < 192) {
        return Buffer.concat([Buffer.from([header, body.length]), body]);
    }
    const adj = body.length - 192;
    return Buffer.concat([
        Buffer.from([
            header,
            (
                adj >> 8
            ) + 192,
            adj & 0xff,
        ]),
        body,
    ]);
}

function openPgpRsaCertificate(): { armored: string; fingerprint: string } {
    const body = Buffer.alloc(6 + Math.ceil(4096 / 8) + 4);
    body[0] = 4;
    body.writeUInt32BE(1_760_000_000, 1);
    body[5] = 1;
    body.writeUInt16BE(4096, 6);
    body[8] = 0x80;
    const signature = Buffer.from([4, 0x13, 1, 10, 0, 0, 0, 0]);
    const cert = Buffer.concat([
        newFormatPacket(6, body),
        newFormatPacket(2, signature),
    ]);
    const inspected = inspectOpenPgpPublicKey(
        encodeOpenPgpArmor(cert),
        "openpgp-rsa4096",
    );
    return { armored: inspected.armored, fingerprint: inspected.fingerprint };
}

async function seedRepoProject() {
    await createUser({ id: OWNER, name: "Repo Owner", email: "repo@example.com" });
    await createOrganization({ id: ORG_ID, slug: "repo-org", name: "Repo Org" });
    await addMember({ organizationId: ORG_ID, userId: OWNER, role: "owner" });
    await createProject({
        id: PROJECT_ID,
        organizationId: ORG_ID,
        slug: "repo-app",
        name: "Repo App",
    });

    const aptTarget = await addTarget({
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
        platform: "linux",
        arch: "x64",
        packageFormat: "deb",
        delivery: "package_repo",
        patchSupported: false,
    });
    const rpmTarget = await addTarget({
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
        platform: "linux",
        arch: "x64",
        packageFormat: "rpm",
        delivery: "package_repo",
        patchSupported: false,
    });
    const channel = await addChannel({
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
        slug: "stable",
        name: "Stable",
    });

    const [release] = await getDb()
        .insert(releases)
        .values({
            organizationId: ORG_ID,
            projectId: PROJECT_ID,
            version: "1.2.3",
            versionCode: 123,
            notes: "",
        })
        .returning();
    if (!release) {
        throw new Error("failed to seed release");
    }

    await upsertRepoConfig(
        OWNER,
        ORG_ID,
        PROJECT_ID,
        "apt",
        {
            enabled: true,
            allowedPackageNames: ["demo"],
            aptOrigin: "Repo Org",
            aptLabel: "Repo App",
            aptComponent: "main",
            aptValidUntilDays: 14,
        },
        null,
    );
    await upsertRepoConfig(
        OWNER,
        ORG_ID,
        PROJECT_ID,
        "rpm",
        {
            enabled: true,
            allowedPackageNames: ["demo"],
            rpmRequirePackageSig: false,
        },
        null,
    );

    const aptKey = openPgpRsaCertificate();
    const rpmKey = openPgpRsaCertificate();
    await createSigningKey(
        OWNER,
        ORG_ID,
        PROJECT_ID,
        {
            usage: "apt_repo",
            scheme: "openpgp-rsa4096",
            publicKey: aptKey.armored,
        },
        null,
    );
    await createSigningKey(
        OWNER,
        ORG_ID,
        PROJECT_ID,
        {
            usage: "rpm_repo",
            scheme: "openpgp-rsa4096",
            publicKey: rpmKey.armored,
        },
        null,
    );

    return { aptTarget, rpmTarget, channel, releaseId: release.id };
}

async function stageAndVerifyDeb(input: {
    releaseId: string;
    targetId: string;
    fileName: string;
    bytes: Buffer;
}) {
    const sha256 = createHash("sha256").update(input.bytes).digest("hex");
    const pkg = await createRepoPackage(
        OWNER,
        ORG_ID,
        PROJECT_ID,
        {
            releaseId: input.releaseId,
            targetId: input.targetId,
            fileName: input.fileName,
            size: input.bytes.length,
            sha256,
        },
        null,
    );
    const stagingKey = `repos/test/${randomUUID()}/${input.fileName}`;
    await putObject({
        bucket: getStagingBucket(),
        key: stagingKey,
        body: input.bytes,
        contentType: "application/octet-stream",
    });
    await getDb()
        .update(repoPackages)
        .set({ state: "verifying", stagingKey, updatedAt: new Date() })
        .where(eq(repoPackages.id, pkg.id));

    const job = await createJob(getDb(), {
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
        kind: "verify_repo_package",
        payload: { repoPackageId: pkg.id },
        createdBy: OWNER,
    });
    await processVerifyRepoPackage({
        jobId: job.id,
        generation: 1,
        workerId: "test-worker",
        projectId: PROJECT_ID,
        organizationId: ORG_ID,
        payload: job.payload,
    });
    return pkg.id;
}

async function seedVerifiedRpm(input: {
    releaseId: string;
    targetId: string;
    fileName: string;
    bytes: Buffer;
}) {
    const sha256 = createHash("sha256").update(input.bytes).digest("hex");
    const sha512 = createHash("sha512").update(input.bytes).digest("hex");
    const objectKey = repoPackageKey({
        projectId: PROJECT_ID,
        format: "rpm",
        sha256,
        fileName: input.fileName,
    });
    await putObject({
        key: objectKey,
        body: input.bytes,
        contentType: "application/octet-stream",
    });
    const [row] = await getDb()
        .insert(repoPackages)
        .values({
            organizationId: ORG_ID,
            projectId: PROJECT_ID,
            releaseId: input.releaseId,
            targetId: input.targetId,
            format: "rpm",
            packageName: "demo",
            packageVersion: "1.2.3-1",
            epoch: null,
            releaseTag: "1",
            repoArch: "x86_64",
            fileName: input.fileName,
            objectKey,
            declaredSha256: sha256,
            verifiedSha256: sha256,
            declaredSize: input.bytes.length,
            verifiedSize: input.bytes.length,
            controlMetadata: {
                name: "demo",
                version: "1.2.3",
                release: "1",
                epoch: "0",
                arch: "x86_64",
                uncompressedSize: 128,
                sha512,
            },
            rpmSigFingerprints: [],
            state: "verified",
            verifiedAt: new Date(),
            createdBy: OWNER,
        })
        .returning();
    return row!.id;
}

async function runLatestSnapshotJob(format: "apt" | "rpm") {
    const [job] = await getDb()
        .select()
        .from(jobs)
        .where(
            and(
                eq(jobs.projectId, PROJECT_ID),
                eq(jobs.kind, "build_repo_snapshot"),
                eq(jobs.state, "queued"),
            ),
        )
        .orderBy(desc(jobs.createdAt))
        .limit(1);
    expect(job).toBeTruthy();
    expect(job!.payload.format).toBe(format);
    return processBuildRepoSnapshot({
        jobId: job!.id,
        generation: 1,
        workerId: "test-worker",
        projectId: PROJECT_ID,
        organizationId: ORG_ID,
        payload: job!.payload,
    });
}

async function latestPublication(format: "apt" | "rpm") {
    const items = await listRepoPublications(OWNER, ORG_ID, PROJECT_ID, { format });
    return items.find((item) => item.state === "awaiting_signature")!;
}

function buildInRelease(releaseBytes: Uint8Array): string {
    return [
        "-----BEGIN PGP SIGNED MESSAGE-----",
        "Hash: SHA512",
        "",
        Buffer.from(releaseBytes).toString("utf8").replace(/\n+$/, ""),
        "-----BEGIN PGP SIGNATURE-----",
        "fake signature",
        "-----END PGP SIGNATURE-----",
        "",
    ].join("\n");
}

describe.skipIf(!process.env.S3_ENDPOINT)("APT/RPM repository integration", () => {
    beforeEach(async () => {
        await truncateAll();
    });

    it("keeps old staging objects while package verification is queued", async () => {
        const { aptTarget, releaseId } = await seedRepoProject();
        const pkg = await createRepoPackage(OWNER, ORG_ID, PROJECT_ID, {
            releaseId,
            targetId: aptTarget.id,
            fileName: "demo_1.2.3_amd64.deb",
            size: 8,
            sha256: "a".repeat(64),
        }, null);
        const stagingKey = "_staging/queued";
        await getDb().update(repoPackages).set({ state: "verifying", stagingKey })
            .where(eq(repoPackages.id, pkg.id));
        const list = vi.spyOn(storage, "listObjects").mockResolvedValueOnce([
            { key: stagingKey, lastModified: new Date(0), size: 8 },
            { key: "_staging/orphan", lastModified: new Date(0), size: 8 },
        ]);
        const remove = vi.spyOn(storage, "deleteObject").mockResolvedValue(undefined);
        try {
            expect(await cleanupOrphanStagingObjects()).toBe(1);
            expect(remove).toHaveBeenCalledExactlyOnceWith({
                bucket: storage.getStagingBucket(), key: "_staging/orphan",
            });
        } finally {
            list.mockRestore();
            remove.mockRestore();
        }
    });

    it("retains a retired package for retry if object deletion fails", async () => {
        const { rpmTarget, releaseId } = await seedRepoProject();
        const id = await seedVerifiedRpm({
            releaseId,
            targetId: rpmTarget.id,
            fileName: "cleanup.rpm",
            bytes: Buffer.from(randomUUID()),
        });
        const [retired] = await getDb().update(repoPackages)
            .set({ state: "retired", deleteAfterAt: new Date(0) })
            .where(eq(repoPackages.id, id))
            .returning();
        const remove = vi.spyOn(
            storage,
            "deleteObject",
        ).mockRejectedValueOnce(new Error("offline"));
        try {
            expect(await cleanupRetiredRepoObjects()).toMatchObject({ packagesCleaned: 0 });
            expect(remove).toHaveBeenCalledWith({
                bucket: storage.getStorageBucket(), key: retired!.objectKey,
            });
        } finally {
            remove.mockRestore();
        }
        expect(await cleanupRetiredRepoObjects()).toMatchObject({ packagesCleaned: 1 });
    });

    it(
        "verifies a deb, builds and signs an APT snapshot, serves it publicly, and rejects tampered signatures",
        async () => {
            const { aptTarget, channel, releaseId } = await seedRepoProject();
            const debBytes = Buffer.from("!<arch>\nfake deb payload for integration test");
            const packageId = await stageAndVerifyDeb({
                releaseId,
                targetId: aptTarget.id,
                fileName: "demo_1.2.3_amd64.deb",
                bytes: debBytes,
            });

            const [verified] = await getDb()
                .select()
                .from(repoPackages)
                .where(eq(repoPackages.id, packageId));
            expect(verified?.state).toBe("verified");
            expect(verified?.packageName).toBe("demo");
            expect(verified?.packageVersion).toBe("1.2.3");
            expect(verified?.verifiedSha256).toBe(
                createHash("sha256").update(debBytes).digest("hex"),
            );

            await addChannelRepoPackage(
                OWNER,
                ORG_ID,
                PROJECT_ID,
                channel.id,
                packageId,
                null,
            );
            await runLatestSnapshotJob("apt");

            const publication = await latestPublication("apt");
            expect(publication.state).toBe("awaiting_signature");
            expect(publication.packageCount).toBe(1);
            expect(publication.validUntil).toBeTruthy();

            const unsigned = await getRepoPublicationUnsignedContent(
                OWNER,
                ORG_ID,
                PROJECT_ID,
                publication.id,
            );
            const releaseText = Buffer.from(unsigned.bytes).toString("utf8");
            expect(releaseText).toContain("Suite: stable");
            expect(releaseText).toContain("Acquire-By-Hash: yes");
            expect(releaseText).toContain("main/binary-amd64/Packages");

            // Tampered detached signature is rejected and the pointer stays untouched.
            await expect(
                submitRepoSignatures(
                    OWNER,
                    ORG_ID,
                    PROJECT_ID,
                    publication.id,
                    {
                        inRelease: buildInRelease(unsigned.bytes),
                        releaseGpg: "INVALID SIGNATURE",
                    },
                    null,
                ),
            ).rejects.toMatchObject({ code: "SIGNATURE_INVALID" });
            expect(await listChannelRepoPointers(
                OWNER,
                ORG_ID,
                PROJECT_ID,
                channel.id,
            )).toHaveLength(0);

            const signed = await submitRepoSignatures(
                OWNER,
                ORG_ID,
                PROJECT_ID,
                publication.id,
                {
                    inRelease: buildInRelease(unsigned.bytes),
                    releaseGpg: "FAKE DETACHED SIGNATURE",
                },
                null,
            );
            expect(signed.state).toBe("verified");
            expect(signed.publishedAt).toBeTruthy();

            const pointers = await listChannelRepoPointers(OWNER, ORG_ID, PROJECT_ID, channel.id);
            expect(pointers).toHaveLength(1);
            expect(pointers[0]!.publicationId).toBe(publication.id);
            expect(pointers[0]!.repoArchKey).toBe("__all__");

            const publicApp = createPublicApp();
            const prefix = "/v3/repo-org/repo-app";

            const inReleaseRes = await publicApp.request(`${prefix}/deb/dists/stable/InRelease`);
            expect(inReleaseRes.status).toBe(200);
            expect(await inReleaseRes.text()).toContain("BEGIN PGP SIGNED MESSAGE");

            const releaseRes = await publicApp.request(`${prefix}/deb/dists/stable/Release`);
            expect(releaseRes.status).toBe(200);
            const servedRelease = await releaseRes.text();
            expect(servedRelease).toContain("Suite: stable");
            expect(servedRelease).toContain("SHA256:");

            const packagesRes = await publicApp.request(
                `${prefix}/deb/dists/stable/main/binary-amd64/Packages`,
            );
            expect(packagesRes.status).toBe(200);
            const packagesText = await packagesRes.text();
            expect(packagesText).toContain("Package: demo");
            expect(packagesText).toContain("Filename: pool/main/d/demo/demo_1.2.3_amd64.deb");
            const packagesSha = createHash("sha256").update(packagesText).digest("hex");

            const byHashRes = await publicApp.request(
                `${prefix}/deb/dists/stable/main/binary-amd64/by-hash/SHA256/${packagesSha}`,
            );
            expect(byHashRes.status).toBe(200);
            expect(await byHashRes.text()).toBe(packagesText);

            const keyRes = await publicApp.request(`${prefix}/deb/key.gpg`);
            expect(keyRes.status).toBe(200);
            expect((
                await keyRes.arrayBuffer()
            ).byteLength).toBeGreaterThan(0);

            const poolRes = await publicApp.request(
                `${prefix}/deb/pool/main/d/demo/demo_1.2.3_amd64.deb`,
            );
            expect(poolRes.status).toBe(302);
            expect(poolRes.headers.get("location")).toContain(
                repoPackageKey({
                    projectId: PROJECT_ID,
                    format: "apt",
                    sha256: verified!.verifiedSha256!,
                    fileName: "demo_1.2.3_amd64.deb",
                }),
            );

            // Expired snapshots are fenced off with 503.
            await getDb()
                .update(repoPublications)
                .set({ validUntil: new Date(Date.now() - 60_000) })
                .where(eq(repoPublications.id, publication.id));
            clearPublicL1Cache();
            const expiredRes = await publicApp.request(`${prefix}/deb/dists/stable/Release`);
            expect(expiredRes.status).toBe(503);
            expect((
                await expiredRes.json() as { code: string }
            ).code).toBe("REPO_SNAPSHOT_EXPIRED");
        },
    );

    it(
        "builds and signs an RPM snapshot, then serves repomd.xml, signatures, and package redirects",
        async () => {
            const { rpmTarget, channel, releaseId } = await seedRepoProject();
            const rpmBytes = Buffer.from("\xed\xab\xee\xdbfake rpm payload");
            const packageId = await seedVerifiedRpm({
                releaseId,
                targetId: rpmTarget.id,
                fileName: "demo-1.2.3-1.x86_64.rpm",
                bytes: rpmBytes,
            });

            await addChannelRepoPackage(
                OWNER,
                ORG_ID,
                PROJECT_ID,
                channel.id,
                packageId,
                null,
            );
            await runLatestSnapshotJob("rpm");

            const publication = await latestPublication("rpm");
            expect(publication.repoArch).toBe("x86_64");
            expect(publication.packageCount).toBe(1);

            const unsigned = await getRepoPublicationUnsignedContent(
                OWNER,
                ORG_ID,
                PROJECT_ID,
                publication.id,
            );
            const repomdText = Buffer.from(unsigned.bytes).toString("utf8");
            expect(repomdText).toContain("<repomd");
            expect(repomdText).toContain("href=\"repodata/");

            const signed = await submitRepoSignatures(
                OWNER,
                ORG_ID,
                PROJECT_ID,
                publication.id,
                { ascSignature: "FAKE RPM DETACHED SIGNATURE" },
                null,
            );
            expect(signed.state).toBe("verified");

            const pointers = await listChannelRepoPointers(OWNER, ORG_ID, PROJECT_ID, channel.id);
            expect(pointers).toHaveLength(1);
            expect(pointers[0]!.repoArchKey).toBe("x86_64");

            const publicApp = createPublicApp();
            const prefix = "/v3/repo-org/repo-app/rpm/stable/x86_64";
            const repomdRes = await publicApp.request(`${prefix}/repodata/repomd.xml`);
            expect(repomdRes.status).toBe(200);
            expect(await repomdRes.text()).toContain("<repomd");
            const ascRes = await publicApp.request(`${prefix}/repodata/repomd.xml.asc`);
            expect(ascRes.status).toBe(200);
            expect(await ascRes.text()).toContain("FAKE RPM DETACHED SIGNATURE");

            const href = /href="repodata\/([^"]+)"/.exec(repomdText)?.[1];
            expect(href).toBeTruthy();
            const repodataRes = await publicApp.request(`${prefix}/repodata/${href}`);
            expect(repodataRes.status).toBe(200);
            expect((
                await repodataRes.arrayBuffer()
            ).byteLength).toBeGreaterThan(0);

            const keyRes = await publicApp.request("/v3/repo-org/repo-app/rpm/key.asc");
            expect(keyRes.status).toBe(200);
            expect(await keyRes.text()).toContain("BEGIN PGP PUBLIC KEY BLOCK");

            const packageRes = await publicApp.request(
                `${prefix}/Packages/demo-1.2.3-1.x86_64.rpm`,
            );
            expect(packageRes.status).toBe(302);
            expect(packageRes.headers.get("location")).toContain(
                repoPackageKey({
                    projectId: PROJECT_ID,
                    format: "rpm",
                    sha256: createHash("sha256").update(rpmBytes).digest("hex"),
                    fileName: "demo-1.2.3-1.x86_64.rpm",
                }),
            );
        },
    );
});
