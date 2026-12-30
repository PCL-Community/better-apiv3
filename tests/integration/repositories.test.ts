import { clearPublicL1Cache } from "@/infrastructure/cache/public-cache";
import * as runtime from "@/infrastructure/config";
import { getDb } from "@/infrastructure/db";
import {
    automationChannels,
    automationFiles,
    automationPlans,
    buildProfiles,
    channelRepoMemberships,
    distributionJobs,
    releases,
    repoPackages,
    repoPublications,
} from "@/infrastructure/db/schema";
import { encodeOpenPgpArmor, inspectOpenPgpPublicKey } from "@/infrastructure/signing/openpgp";
import { repoPackageKey } from "@/infrastructure/storage/keys";
import { checkStorageQuota } from "@/infrastructure/storage/quota";
import * as storage from "@/infrastructure/storage/s3";
import { putObject } from "@/infrastructure/storage/s3";
import { listDistributionJobs } from "@/modules/automation/distribution";
import {
    activateDistribution,
    prepareDistribution,
    renewDistributions,
} from "@/modules/automation/distribution-worker";
import { approvalSchema, parseApproval } from "@/modules/automation/protocol";
import { controlPlan } from "@/modules/automation/runner";
import { enqueue } from "@/modules/automation/service";
import { repositoryTrust } from "@/modules/repositories/client-trust";
import * as distributionSigning from "@/modules/repositories/distribution-signing";
import {
    listChannelRepoPointers,
    listRepoPublications,
    upsertRepoConfig,
} from "@/modules/repositories/service";
import { createSigningKey, listSigningKeys, updateSigningKey } from "@/modules/signing/service";
import { createPublicApp } from "@/server/public-app";
import { eq } from "drizzle-orm";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { cleanupRetiredRepoObjects } from "../../worker/processors/maintenance";
import { admitRepoPackage } from "../../worker/processors/verify-repo-package";
import {
    addChannel,
    addMember,
    addTarget,
    createOrganization,
    createProject,
    createUser,
    truncateAll,
} from "../helpers/db";
import { memoryStorage, seedDistribution } from "../helpers/distribution";

const ORG_ID = "77777777-7777-4777-8777-777777777771";
const PROJECT_ID = "77777777-7777-4777-8777-777777777772";
const OWNER = "repo_owner";

function newFormatPacket(tag: number, body: Buffer): Buffer {
    const header = 0xc0 | (tag & 0x3f);
    if (body.length < 192) {
        return Buffer.concat([Buffer.from([header, body.length]), body]);
    }
    const adj = body.length - 192;
    return Buffer.concat([Buffer.from([header, (adj >> 8) + 192, adj & 0xff]), body]);
}

function openPgpRsaCertificate(created = 1_760_000_000): { armored: string; fingerprint: string } {
    const body = Buffer.alloc(6 + Math.ceil(4096 / 8) + 4);
    body[0] = 4;
    body.writeUInt32BE(created, 1);
    body[5] = 1;
    body.writeUInt16BE(4096, 6);
    body[8] = 0x80;
    const signature = Buffer.from([4, 0x13, 1, 10, 0, 0, 0, 0]);
    const cert = Buffer.concat([newFormatPacket(6, body), newFormatPacket(2, signature)]);
    const inspected = inspectOpenPgpPublicKey(encodeOpenPgpArmor(cert), "openpgp-rsa4096");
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
    });
    const rpmTarget = await addTarget({
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
        platform: "linux",
        arch: "x64",
        packageFormat: "rpm",
        delivery: "package_repo",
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
        bucket: storage.getStorageBucket(),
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

async function latestPublication(format: "apt" | "rpm") {
    const items = await listRepoPublications(OWNER, ORG_ID, PROJECT_ID, { format });
    return items[0]!;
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

describe("repository publication lifecycle", () => {
    beforeEach(truncateAll);

    it("reuses a pending withdrawal while the signer is down and switches only once", async () => {
        const db = getDb();
        const { channel, releaseId } = await seedRepoProject();
        const objects = memoryStorage();
        const body = Buffer.from("!<arch>\nfake deb payload");
        const sha256 = createHash("sha256").update(body).digest("hex");
        const objectKey = `automation/${PROJECT_ID}/${sha256}/demo.deb`;
        objects.set(objectKey, body);
        const { settings, plan } = await seedDistribution({
            releaseId,
            channelId: channel.id,
            organizationId: ORG_ID,
            projectId: PROJECT_ID,
            objectKey,
            file: {
                name: "demo.deb",
                sha256,
                bytes: body.length,
                publish: false,
                repository: "apt",
                arch: "x64",
            },
        });
        const signer = vi
            .spyOn(distributionSigning, "signRepoEntry")
            .mockImplementation(async ({ bytes }) => ({
                inRelease: buildInRelease(bytes),
                releaseGpg: "FAKE DETACHED SIGNATURE",
            }));
        try {
            await prepareDistribution(plan, settings);
            await db.transaction((tx) => activateDistribution(tx, plan, settings));
            await db.update(automationChannels).set({ currentId: releaseId, paused: true });
            await createSigningKey(
                OWNER,
                ORG_ID,
                PROJECT_ID,
                {
                    usage: "apt_repo",
                    scheme: "openpgp-rsa4096",
                    publicKey: openPgpRsaCertificate(1_760_000_002).armored,
                },
                null,
            );
            signer
                .mockRejectedValueOnce(new Error("offline"))
                .mockRejectedValueOnce(new Error("offline"));
            await Promise.all([renewDistributions(true), renewDistributions(true)]);
            const count = objects.size;
            const pending = await latestPublication("apt");
            expect(pending.state).toBe("awaiting_signature");
            await renewDistributions(true);
            expect(signer).toHaveBeenCalledTimes(2);
            expect(signer.mock.calls[1]![0].fingerprints).toEqual(
                signer.mock.calls[0]![0].fingerprints,
            );
            await db.update(distributionJobs).set({ retryAt: new Date(0) });
            await renewDistributions(true);
            expect(objects.size).toBe(count);
            expect(await db.select().from(repoPublications)).toHaveLength(2);
            await db.update(distributionJobs).set({ retryAt: new Date(0) });
            await renewDistributions(true);
            expect(await latestPublication("apt")).toMatchObject({
                id: pending.id,
                state: "verified",
                publishedAt: expect.any(String),
            });
            const path = `/v3/repo-org/repo-app/deb/pool/main/d/demo/${sha256}.deb`;
            expect((await createPublicApp().request(path)).status).toBe(302);
        } finally {
            vi.restoreAllMocks();
        }
    });

    it.each(["apt", "rpm"] as const)(
        "preserves signed %s keyrings across rotations",
        async (format) => {
            await seedRepoProject();
            const app = createPublicApp();
            const path =
                "/v3/repo-org/repo-app/" + (format === "apt" ? "deb/key.gpg" : "rpm/key.asc");
            const trust = () => repositoryTrust("repo-org", "repo-app", PROJECT_ID, format);
            const first = await trust();
            const usage = format === "apt" ? "apt_repo" : "rpm_repo";
            const [original] = await listSigningKeys(OWNER, ORG_ID, PROJECT_ID, usage);
            await createSigningKey(
                OWNER,
                ORG_ID,
                PROJECT_ID,
                {
                    usage,
                    scheme: "openpgp-rsa4096",
                    publicKey: openPgpRsaCertificate(1_760_000_001).armored,
                },
                null,
            );
            const both = await trust();
            await updateSigningKey(
                OWNER,
                ORG_ID,
                PROJECT_ID,
                original!.keyId,
                "retired",
                null,
                usage,
            );
            const latest = await trust();
            const digests = [first.keySha256, both.keySha256, latest.keySha256];
            expect(new Set(digests).size).toBe(3);
            for (const digest of digests) {
                const response = await app.request(`${path}?sha256=${digest}`);
                expect(response.status).toBe(200);
                const bytes = Buffer.from(await response.arrayBuffer());
                expect(createHash("sha256").update(bytes).digest("hex")).toBe(digest);
            }
            expect((await app.request(`${path}?sha256=${"0".repeat(64)}`)).status).toBe(404);
        },
    );

    it.each(["cancel", "expire"])("allows the same package version after %s", async (cause) => {
        const { channel, releaseId } = await seedRepoProject();
        const db = getDb();
        const scope = { organizationId: ORG_ID, projectId: PROJECT_ID, releaseId };
        const body = (revision: string) =>
            Buffer.from(`!<arch>
fake deb ${revision}`);
        const file = (bytes: Buffer) => {
            const sha256 = createHash("sha256").update(bytes).digest("hex");
            return {
                objectKey: `automation/${PROJECT_ID}/${sha256}/demo.deb`,
                file: {
                    name: "demo.deb",
                    sha256,
                    bytes: bytes.length,
                    publish: false,
                    repository: "apt" as const,
                    arch: "x64" as const,
                },
            };
        };
        const { objectKey, file: info } = file(body("one"));
        const { plan, settings } = await seedDistribution({
            ...scope,
            channelId: channel.id,
            objectKey,
            file: info,
        });
        await db
            .update(automationPlans)
            .set({ state: "building", signatures: [], indexBytes: null, indexSha: null });
        vi.spyOn(storage, "getStorageBucket").mockReturnValue("local-test");
        vi.spyOn(storage, "deleteObject").mockResolvedValue(undefined);
        vi.spyOn(storage, "readObjectStream").mockImplementation(
            async ({ key }) => new Response(body(key === objectKey ? "one" : "two")).body!,
        );
        try {
            const admit = (revision: string, id = releaseId) => {
                const next = file(body(revision));
                return admitRepoPackage({
                    ...scope,
                    releaseId: id,
                    format: "apt",
                    arch: "x64",
                    objectKey: next.objectKey,
                    size: next.file.bytes,
                    sha256: next.file.sha256,
                });
            };
            await admit("one");
            await db.update(automationPlans).set({ state: "failed" });
            const path = `/v3/repo-org/repo-app/deb/pool/main/d/demo/${info.sha256}.deb`;
            expect((await createPublicApp().request(path)).status).toBe(404);
            await controlPlan(channel.id, PROJECT_ID, releaseId, "retry", OWNER);
            expect(await db.select().from(repoPackages)).toHaveLength(0);
            const next = file(body("two"));
            await db.insert(automationFiles).values({
                planId: releaseId,
                name: next.file.name,
                token: "new",
                size: next.file.bytes,
                metadata: JSON.stringify(next.file),
                objectKey: next.objectKey,
            });
            await db.update(automationPlans).set({ state: "building" });
            await admit("two");
            if (cause === "cancel") {
                await controlPlan(channel.id, PROJECT_ID, releaseId, "cancel", OWNER);
            } else {
                const expired = {
                    ...parseApproval(plan.approval),
                    issuedAt: new Date(Date.now() - 10800000).toISOString(),
                    expiresAt: new Date(Date.now() - 3600000).toISOString(),
                };
                await db
                    .update(automationPlans)
                    .set({ state: "failed", approval: JSON.stringify(expired) });
                await db.update(releases).set({ state: "failed" });
            }
            const operator = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
            const approvalKey = operator.publicKey
                .export({ format: "der", type: "spki" })
                .toString("base64");
            const target = await addTarget({
                organizationId: ORG_ID,
                projectId: PROJECT_ID,
                platform: "linux",
                arch: "x64",
                packageFormat: "tar-gz",
                delivery: "direct",
            });
            const source = { ...settings, targetIds: [target.id], approvalKeys: [approvalKey] };
            await db.update(automationChannels).set({ settings: source });
            const previous = parseApproval(plan.approval);
            await db.insert(buildProfiles).values({
                projectId: PROJECT_ID,
                profile: {
                    ...source,
                    channels: {},
                    baseline: { code: 1, base: "1.0.0" },
                    github: false,
                    repositories: ["apt"],
                    sparkle: false,
                    commit: previous.commit,
                    versionFile: "version.json",
                    basePointer: "/version",
                    codePointer: "/code",
                },
            });
            const replacement = randomUUID();
            const now = Date.now();
            const approval = JSON.stringify(
                approvalSchema.parse({
                    ...previous,
                    id: replacement,
                    versionCode: 124,
                    issuedAt: new Date(now).toISOString(),
                    expiresAt: new Date(now + 7200000).toISOString(),
                }),
            );
            const approvalSig = sign("sha256", Buffer.from(approval), {
                key: operator.privateKey,
                dsaEncoding: "ieee-p1363",
            }).toString("base64");
            expect(
                await enqueue(channel.id, approval, {
                    userId: OWNER,
                    projectId: PROJECT_ID,
                    approvalKey,
                    approvalSig,
                }),
            ).toBe(replacement);
            expect(await db.select().from(repoPackages)).toHaveLength(0);
            expect(storage.deleteObject).toHaveBeenCalledTimes(2);
            await expect(admit("two")).rejects.toThrow("构建已失效");
            await db.insert(automationFiles).values({
                planId: replacement,
                name: next.file.name,
                token: "new",
                size: next.file.bytes,
                metadata: JSON.stringify(next.file),
                objectKey: next.objectKey,
            });
            await db
                .update(automationPlans)
                .set({ state: "building" })
                .where(eq(automationPlans.id, replacement));
            await admit("two", replacement);
            expect(await db.select().from(repoPackages)).toMatchObject([
                { releaseId: replacement, packageVersion: "1.2.3", state: "verified" },
            ]);
        } finally {
            vi.restoreAllMocks();
        }
    });
});

describe.skipIf(!process.env.S3_ENDPOINT)("APT/RPM repository integration", () => {
    beforeEach(async () => {
        await truncateAll();
    });

    it("keeps the last package key until the dependent RPM has left all channels", async () => {
        const { channel, rpmTarget, releaseId } = await seedRepoProject();
        const db = getDb();
        const id = await seedVerifiedRpm({
            releaseId,
            targetId: rpmTarget.id,
            fileName: "demo.rpm",
            bytes: Buffer.from("package"),
        });
        const key = await createSigningKey(
            OWNER,
            ORG_ID,
            PROJECT_ID,
            {
                usage: "rpm_package",
                scheme: "openpgp-rsa4096",
                publicKey: openPgpRsaCertificate().armored,
            },
            null,
        );
        await db
            .update(repoPackages)
            .set({ rpmSigFingerprints: [key.fingerprint] })
            .where(eq(repoPackages.id, id));
        await db.insert(channelRepoMemberships).values({
            organizationId: ORG_ID,
            projectId: PROJECT_ID,
            channelId: channel.id,
            format: "rpm",
            repoPackageId: id,
        });
        const retire = () =>
            updateSigningKey(OWNER, ORG_ID, PROJECT_ID, key.keyId, "retired", null, "rpm_package");
        expect(await listSigningKeys(OWNER, ORG_ID, PROJECT_ID, "rpm_package")).toMatchObject([
            { dependentPackages: ["demo.rpm"] },
        ]);
        await expect(retire()).rejects.toMatchObject({ code: "RPM_PACKAGE_KEY_IN_USE" });
        await db
            .update(channelRepoMemberships)
            .set({ removedAt: new Date() })
            .where(eq(channelRepoMemberships.repoPackageId, id));
        await expect(retire()).resolves.toMatchObject({ state: "retired" });
    });

    it("prepares, retries signing and renews an automated APT release without switching prematurely", async () => {
        const { channel, releaseId } = await seedRepoProject();
        const db = getDb();
        const body = Buffer.from("!<arch>\nfake deb payload");
        const sha256 = createHash("sha256").update(body).digest("hex");
        const objectKey = `automation/${PROJECT_ID}/${sha256}/demo.deb`;
        await putObject({
            bucket: storage.getStorageBucket(),
            key: objectKey,
            body,
            contentType: "application/octet-stream",
        });
        const { settings, plan } = await seedDistribution({
            releaseId,
            channelId: channel.id,
            organizationId: ORG_ID,
            projectId: PROJECT_ID,
            objectKey,
            file: {
                name: "demo.deb",
                sha256,
                bytes: body.length,
                publish: false,
                repository: "apt",
                arch: "x64",
            },
        });
        const signer = vi
            .spyOn(distributionSigning, "signRepoEntry")
            .mockRejectedValueOnce(new Error("signer offline"))
            .mockImplementation(async ({ bytes }) => ({
                inRelease: buildInRelease(bytes),
                releaseGpg: "FAKE DETACHED SIGNATURE",
            }));
        const pointers = () => listChannelRepoPointers(OWNER, ORG_ID, PROJECT_ID, channel.id);
        try {
            await expect(prepareDistribution(plan, settings)).rejects.toThrow("signer offline");
            const [failed] = await listDistributionJobs(releaseId);
            expect(failed?.state).toBe("failed");
            expect(await prepareDistribution(plan, settings)).toBe(true);
            expect(await pointers()).toHaveLength(0);
            await getDb().transaction((tx) => activateDistribution(tx, plan, settings));
            await getDb().transaction((tx) => activateDistribution(tx, plan, settings));
            expect((await pointers())[0]?.publicationId).toBe(failed!.publicationId);
            expect(signer).toHaveBeenCalledTimes(2);
            await db
                .update(automationChannels)
                .set({ currentId: releaseId })
                .where(eq(automationChannels.channelId, channel.id));
            await db
                .update(repoPublications)
                .set({ validUntil: new Date(Date.now() + 1000) })
                .where(eq(repoPublications.id, failed!.publicationId!));
            await renewDistributions();
            expect((await pointers())[0]?.publicationId).not.toBe(failed!.publicationId);
            expect(signer).toHaveBeenCalledTimes(3);
            await db
                .update(automationChannels)
                .set({ paused: true })
                .where(eq(automationChannels.channelId, channel.id));
            await renewDistributions(true);
            const [withdrawn] = await db
                .select()
                .from(repoPublications)
                .where(eq(repoPublications.id, (await pointers())[0]!.publicationId));
            expect(withdrawn).toMatchObject({ source: "withdrawal", packageCount: 0 });
            await renewDistributions(true);
            expect(signer).toHaveBeenCalledTimes(4);
        } finally {
            signer.mockRestore();
        }
    });

    it("charges retired packages against the upload quota until their objects are deleted", async () => {
        const { rpmTarget, releaseId } = await seedRepoProject();
        const id = await seedVerifiedRpm({
            releaseId,
            targetId: rpmTarget.id,
            fileName: "old.rpm",
            bytes: Buffer.from(randomUUID()),
        });
        await getDb()
            .update(repoPackages)
            .set({ state: "retired", deleteAfterAt: new Date(0) })
            .where(eq(repoPackages.id, id));
        const upload = () => checkStorageQuota(getDb(), PROJECT_ID, 1024);
        const config = runtime.getConfig();
        const settings = vi.spyOn(runtime, "getConfig").mockReturnValue({
            ...config,
            project: { ...config.project, maxStorage: 1024 },
        });
        try {
            await expect(upload()).rejects.toMatchObject({
                status: 413,
                code: "PROJECT_STORAGE_QUOTA_EXCEEDED",
            });
            expect(await cleanupRetiredRepoObjects()).toMatchObject({ packagesCleaned: 1 });
            await expect(upload()).resolves.toBeUndefined();
        } finally {
            settings.mockRestore();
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
        const [retired] = await getDb()
            .update(repoPackages)
            .set({ state: "retired", deleteAfterAt: new Date(0) })
            .where(eq(repoPackages.id, id))
            .returning();
        const remove = vi
            .spyOn(storage, "deleteObject")
            .mockRejectedValueOnce(new Error("offline"));
        try {
            expect(await cleanupRetiredRepoObjects()).toMatchObject({ packagesCleaned: 0 });
            expect(remove).toHaveBeenCalledWith({
                bucket: storage.getStorageBucket(),
                key: retired!.objectKey,
            });
        } finally {
            remove.mockRestore();
        }
        expect(await cleanupRetiredRepoObjects()).toMatchObject({ packagesCleaned: 1 });
    });

    it("verifies a deb, builds and signs an APT snapshot, serves it publicly, and rejects tampered signatures", async () => {
        const { channel, releaseId } = await seedRepoProject();
        const debBytes = Buffer.from("!<arch>\nfake deb payload for integration test");
        const sha256 = createHash("sha256").update(debBytes).digest("hex");
        const objectKey = `automation/${PROJECT_ID}/${sha256}/demo.deb`;
        await putObject({
            bucket: storage.getStorageBucket(),
            key: objectKey,
            body: debBytes,
            contentType: "application/octet-stream",
        });
        const input = {
            organizationId: ORG_ID,
            projectId: PROJECT_ID,
            releaseId,
            format: "apt" as const,
            arch: "x64" as const,
            sha256,
            size: debBytes.length,
            objectKey,
        };
        const packageId = await admitRepoPackage(input);
        expect(await admitRepoPackage(input)).toBe(packageId);
        await expect(admitRepoPackage({ ...input, sha256: "0".repeat(64) })).rejects.toThrow();
        const [verified] = await getDb()
            .select()
            .from(repoPackages)
            .where(eq(repoPackages.id, packageId));
        expect(verified?.state).toBe("verified");
        expect(verified?.packageName).toBe("demo");
        expect(verified?.packageVersion).toBe("1.2.3");
        expect(verified?.verifiedSha256).toBe(createHash("sha256").update(debBytes).digest("hex"));

        const { settings, plan } = await seedDistribution({
            releaseId,
            channelId: channel.id,
            organizationId: ORG_ID,
            projectId: PROJECT_ID,
            objectKey,
            file: {
                name: "demo.deb",
                sha256,
                bytes: debBytes.length,
                publish: false,
                repository: "apt",
                arch: "x64",
            },
        });
        const signer = vi
            .spyOn(distributionSigning, "signRepoEntry")
            .mockImplementationOnce(async ({ bytes }) => ({
                inRelease: buildInRelease(bytes),
                releaseGpg: "INVALID SIGNATURE",
            }))
            .mockImplementation(async ({ bytes }) => ({
                inRelease: buildInRelease(bytes),
                releaseGpg: "FAKE DETACHED SIGNATURE",
            }));
        try {
            await expect(prepareDistribution(plan, settings)).rejects.toMatchObject({
                code: "SIGNATURE_INVALID",
            });
            expect(
                await listChannelRepoPointers(OWNER, ORG_ID, PROJECT_ID, channel.id),
            ).toHaveLength(0);
            const unsigned = await latestPublication("apt");
            expect(unsigned.state).toBe("awaiting_signature");
            expect(unsigned.packageCount).toBe(1);
            expect(unsigned.validUntil).toBeTruthy();
            const releaseText = Buffer.from(signer.mock.calls[0]![0].bytes).toString("utf8");
            expect(releaseText).toContain("Suite: stable");
            expect(releaseText).toContain("Acquire-By-Hash: yes");
            expect(releaseText).toContain("main/binary-amd64/Packages");
            await prepareDistribution(plan, settings);
            await getDb().transaction((tx) => activateDistribution(tx, plan, settings));
        } finally {
            signer.mockRestore();
        }
        const publication = await latestPublication("apt");
        expect(publication.state).toBe("verified");
        expect(publication.publishedAt).toBeTruthy();

        const pointers = await listChannelRepoPointers(OWNER, ORG_ID, PROJECT_ID, channel.id);
        expect(pointers).toHaveLength(1);
        expect(pointers[0]!.publicationId).toBe(publication.id);
        expect(pointers[0]!.repoArchKey).toBe("__all__");
        expect(pointers[0]!.aptComponent).toBe("main");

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
        expect(packagesText).toContain(`Filename: pool/main/d/demo/${sha256}.deb`);
        const packagesSha = createHash("sha256").update(packagesText).digest("hex");

        const byHashRes = await publicApp.request(
            `${prefix}/deb/dists/stable/main/binary-amd64/by-hash/SHA256/${packagesSha}`,
        );
        expect(byHashRes.status).toBe(200);
        expect(await byHashRes.text()).toBe(packagesText);
        const sha512 = createHash("sha512").update(packagesText).digest("hex");
        expect(servedRelease).toContain(sha512);
        const strong = await publicApp.request(
            `${prefix}/deb/dists/stable/main/binary-amd64/by-hash/SHA512/${sha512}`,
        );
        expect(strong.status).toBe(200);
        expect(await strong.text()).toBe(packagesText);

        const keyRes = await publicApp.request(`${prefix}/deb/key.gpg`);
        expect(keyRes.status).toBe(200);
        expect((await keyRes.arrayBuffer()).byteLength).toBeGreaterThan(0);

        const poolRes = await publicApp.request(`${prefix}/deb/pool/main/d/demo/${sha256}.deb`);
        expect(poolRes.status).toBe(302);
        expect(poolRes.headers.get("location")).toContain(objectKey);

        // Expired snapshots are fenced off with 503.
        await getDb()
            .update(repoPublications)
            .set({ validUntil: new Date(Date.now() - 60_000) })
            .where(eq(repoPublications.id, publication.id));
        clearPublicL1Cache();
        const expiredRes = await publicApp.request(`${prefix}/deb/dists/stable/Release`);
        expect(expiredRes.status).toBe(503);
        expect(((await expiredRes.json()) as { code: string }).code).toBe("REPO_SNAPSHOT_EXPIRED");
    });

    it("builds and signs an RPM snapshot, then serves repomd.xml, signatures, and package redirects", async () => {
        const { rpmTarget, channel, releaseId } = await seedRepoProject();
        const rpmBytes = Buffer.from("\xed\xab\xee\xdbfake rpm payload");
        const packageId = await seedVerifiedRpm({
            releaseId,
            targetId: rpmTarget.id,
            fileName: "demo-1.2.3-1.x86_64.rpm",
            bytes: rpmBytes,
        });

        const [pkg] = await getDb()
            .select()
            .from(repoPackages)
            .where(eq(repoPackages.id, packageId));
        const { settings, plan } = await seedDistribution({
            releaseId,
            channelId: channel.id,
            organizationId: ORG_ID,
            projectId: PROJECT_ID,
            objectKey: pkg!.objectKey!,
            file: {
                name: pkg!.fileName,
                sha256: pkg!.verifiedSha256!,
                bytes: rpmBytes.length,
                publish: false,
                repository: "rpm",
                arch: "x64",
            },
        });
        const signer = vi
            .spyOn(distributionSigning, "signRepoEntry")
            .mockResolvedValue({ ascSignature: "FAKE RPM DETACHED SIGNATURE" });
        let repomdText: string;
        try {
            await prepareDistribution(plan, settings);
            const publication = await latestPublication("rpm");
            expect(publication.repoArch).toBe("x86_64");
            expect(publication.packageCount).toBe(1);
            expect(publication.state).toBe("verified");
            expect(publication.publishedAt).toBeNull();
            repomdText = Buffer.from(signer.mock.calls[0]![0].bytes).toString("utf8");
            expect(repomdText).toContain("<repomd");
            expect(repomdText).toContain('href="repodata/');
            await getDb().transaction((tx) => activateDistribution(tx, plan, settings));
        } finally {
            signer.mockRestore();
        }
        const pointers = await listChannelRepoPointers(OWNER, ORG_ID, PROJECT_ID, channel.id);
        expect(pointers).toHaveLength(1);
        expect(pointers[0]!.repoArchKey).toBe("x86_64");
        expect(pointers[0]!.aptComponent).toBeNull();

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
        expect((await repodataRes.arrayBuffer()).byteLength).toBeGreaterThan(0);

        const keyRes = await publicApp.request("/v3/repo-org/repo-app/rpm/key.asc");
        expect(keyRes.status).toBe(200);
        expect(await keyRes.text()).toContain("BEGIN PGP PUBLIC KEY BLOCK");

        const packageRes = await publicApp.request(`${prefix}/Packages/demo-1.2.3-1.x86_64.rpm`);
        expect(packageRes.status).toBe(302);
        expect(packageRes.headers.get("location")).toContain(
            repoPackageKey({
                projectId: PROJECT_ID,
                format: "rpm",
                sha256: createHash("sha256").update(rpmBytes).digest("hex"),
                fileName: "demo-1.2.3-1.x86_64.rpm",
            }),
        );
    });
});
