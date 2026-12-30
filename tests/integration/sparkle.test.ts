import { getDb } from "@/infrastructure/db";
import {
    artifacts,
    automationChannels,
    automationFiles,
    automationPlans,
    objectMirrorStates,
    projects,
    releaseNotes,
    releases,
    signingKeys,
    sparklePublications,
    storageMirrors,
} from "@/infrastructure/db/schema";
import { signManifest, verifyManifestSignature } from "@/infrastructure/signing/manifest";
import {
    currentDelegation,
    projectPolicies,
    registerDelegation,
} from "@/modules/automation/delegations";
import {
    activateDistribution,
    prepareDistribution,
    renewDistributions,
} from "@/modules/automation/distribution-worker";
import { headType, sha256 } from "@/modules/automation/protocol";
import { headBytes } from "@/modules/automation/service";
import { finishDistribution } from "@/modules/automation/signing";
import * as distributionSigning from "@/modules/repositories/distribution-signing";
import { createSigningKey } from "@/modules/signing/service";
import { listSparklePublications, upsertSparkleConfig } from "@/modules/sparkle/service";
import { createPublicApp } from "@/server/public-app";
import { and, eq } from "drizzle-orm";
import { constants, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

const ORG_ID = "88888888-8888-4888-8888-888888888881";
const PROJECT_ID = "99999999-9999-4999-8999-999999999991";
const OWNER = "sparkle_owner";

const ml = generateKeyPairSync("ml-dsa-87");
const rsa = generateKeyPairSync("rsa", { modulusLength: 4096 });
const privateKeys = new Map([
    ["ml-dsa-87", ml.privateKey] as const,
    ["rsa-4096", rsa.privateKey] as const,
]);

async function seedSparkleProject() {
    await createUser({ id: OWNER, name: "Sparkle Owner", email: "sparkle@example.com" });
    await createOrganization({ id: ORG_ID, slug: "sparkle-org", name: "Sparkle Org" });
    await addMember({ organizationId: ORG_ID, userId: OWNER, role: "owner" });
    await createProject({
        id: PROJECT_ID,
        organizationId: ORG_ID,
        slug: "sparkle-app",
        name: "Sparkle App",
    });

    const target = await addTarget({
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
        platform: "macos",
        arch: "arm64",
        packageFormat: "zip",
        delivery: "direct",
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
            version: "2.0.0",
            versionCode: 200,
            notes: "# Hello 2.0.0\n\n<script>alert(1)</script>\n\n- PQC Sparkle ready",
        })
        .returning();

    const objectKey = `automation/${PROJECT_ID}/${"d".repeat(64)}/SparkleApp-2.0.0-arm64.zip`;
    const [artifact] = await getDb()
        .insert(artifacts)
        .values({
            organizationId: ORG_ID,
            projectId: PROJECT_ID,
            releaseId: release!.id,
            targetId: target.id,
            fileName: "SparkleApp-2.0.0-arm64.zip",
            objectKey,
            sha256: "d".repeat(64),
            size: 2048,
            format: "zip",
        })
        .returning();

    const [mirror] = await getDb()
        .insert(storageMirrors)
        .values({
            organizationId: ORG_ID,
            projectId: PROJECT_ID,
            name: "edge-jp",
            kind: "http",
            groupName: "default",
            publicBaseUrl: "https://jp.cdn.test",
            required: false,
            enabled: true,
        })
        .returning();
    await getDb()
        .insert(objectMirrorStates)
        .values({
            objectKey,
            mirrorId: mirror!.id,
            organizationId: ORG_ID,
            projectId: PROJECT_ID,
            objectSize: 2048,
            objectSha256: "d".repeat(64),
            state: "ready",
            verifiedAt: new Date(),
        });

    await createSigningKey(
        OWNER,
        ORG_ID,
        PROJECT_ID,
        {
            usage: "sparkle_feed",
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
            usage: "sparkle_feed",
            scheme: "rsa-4096",
            publicKey: rsa.publicKey.export({ type: "spki", format: "pem" }).toString(),
        },
        null,
    );

    await upsertSparkleConfig(
        OWNER,
        ORG_ID,
        PROJECT_ID,
        {
            enabled: true,
            bundleIdentifier: "com.example.SparkleApp",
            feedTitle: "Sparkle App Feed",
            feedDescription: "Official PQC macOS updates",
            defaultMinMacosVersion: "13.0.0",
            notesMode: "external_html",
            enclosureBaseUrl: "https://dl.example.com",
            includeMirrorsExtension: true,
        },
        null,
    );

    const archiveSignature = Buffer.alloc(64, 23).toString("base64");
    const { plan, settings } = await seedDistribution({
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
        channelId: channel.id,
        releaseId: release!.id,
        targetId: target.id,
        objectKey: artifact!.objectKey,
        file: {
            name: artifact!.fileName,
            sha256: artifact!.sha256,
            bytes: artifact!.size,
            publish: false,
            arch: "arm64",
            sparkle: true,
            sparkleVersion: "2000",
            sparkleSignature: archiveSignature,
            target: { platform: "macos", arch: "arm64", packageFormat: "zip", format: "zip" },
        },
    });
    return { channel, release: release!, artifact: artifact!, plan, settings, archiveSignature };
}

async function activeSparkleKeyRows() {
    return getDb()
        .select()
        .from(signingKeys)
        .where(
            and(
                eq(signingKeys.projectId, PROJECT_ID),
                eq(signingKeys.usage, "sparkle_feed"),
                eq(signingKeys.state, "active"),
            ),
        );
}

async function signSparkle(bytes: Uint8Array, domain: "sparkle" | "manifest" = "sparkle") {
    return (await activeSparkleKeyRows()).map((key) => ({
        scheme: key.scheme as "ml-dsa-87" | "rsa-4096",
        keyId: key.keyId,
        signature: signManifest({
            bytes,
            scheme: key.scheme as "ml-dsa-87" | "rsa-4096",
            privateKey: privateKeys.get(key.scheme as "ml-dsa-87" | "rsa-4096")!,
            domain,
        }).toString("base64"),
    }));
}

function testSigners() {
    const pairs = [
        generateKeyPairSync("ml-dsa-87"),
        generateKeyPairSync("rsa", { modulusLength: 4096 }),
    ];
    const keys = pairs.map(({ publicKey }, i) => {
        const bytes = publicKey.export({ type: "spki", format: "der" });
        return {
            algorithm: i ? ("rsa-4096-pss-sha512" as const) : ("ml-dsa-87" as const),
            spkiBase64: bytes.toString("base64"),
            keyid: sha256(bytes),
        };
    });
    const signatures = (type: string, payload: string) => {
        const message = Buffer.from(
            `DSSEv1 ${type.length} ${type} ${Buffer.byteLength(payload)} ${payload}`,
        );
        return pairs.map(({ privateKey }, i) => ({
            keyid: keys[i]!.keyid,
            sig: (i
                ? sign("sha512", message, {
                      key: privateKey,
                      padding: constants.RSA_PKCS1_PSS_PADDING,
                      saltLength: 64,
                  })
                : sign(null, message, privateKey)
            ).toString("base64"),
        }));
    };
    return { keys, signatures };
}

describe("Sparkle integration", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });
    beforeEach(async () => {
        await truncateAll();
    });

    it("keeps renewals on the live feed keys until a matching release can switch", async () => {
        const db = getDb();
        memoryStorage();
        const { channel, release, plan, settings, artifact } = await seedSparkleProject();
        const root = testSigners();
        const heads = testSigners();
        const roots = root.keys;
        const operator = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
        const approvalKey = operator.publicKey
            .export({ type: "spki", format: "der" })
            .toString("base64");
        await db
            .update(automationChannels)
            .set({ settings: { ...settings, keys: heads.keys, approvalKeys: [approvalKey] } });
        const register = async (revision: number) => {
            const payloadType = "application/vnd.apiv3.channel-policy.v1+json" as const;
            const payload = Buffer.from(
                JSON.stringify({
                    version: 1,
                    revision,
                    expiresAt: new Date(Date.now() + 86400000).toISOString(),
                    policies: await projectPolicies(db, PROJECT_ID),
                }),
            );
            const signatures = root.signatures(payloadType, payload.toString());
            return registerDelegation(PROJECT_ID, OWNER, {
                fingerprints: roots.map((r) => r.keyid),
                bundle: {
                    roots,
                    delegation: { payloadType, payload: payload.toString("base64"), signatures },
                },
            });
        };
        const first = await register(1);
        const signatures = vi
            .spyOn(distributionSigning, "signAppcast")
            .mockImplementation(({ bytes }) => signSparkle(bytes));
        await prepareDistribution(plan, settings);
        await db.transaction((tx) => activateDistribution(tx, plan, settings));
        const originalKeys = signatures.mock.calls[0]![0].required;
        const previous = JSON.stringify({ epoch: 1, policyVersion: 1, releaseId: release.id });
        await db.update(automationPlans).set({ state: "published", publishedAt: new Date() });
        await db.update(automationChannels).set({
            currentId: release.id,
            delegationSha: first.digest,
            signedHead: {
                payloadType: headType,
                signatures: heads.signatures(headType, previous),
                payload: Buffer.from(previous).toString("base64"),
            },
        });
        const next = generateKeyPairSync("ml-dsa-87");
        await createSigningKey(
            OWNER,
            ORG_ID,
            PROJECT_ID,
            {
                usage: "sparkle_feed",
                scheme: "ml-dsa-87",
                publicKey: next.publicKey.export({ type: "spki", format: "pem" }).toString(),
            },
            null,
        );
        const renew = async () => {
            await db.update(sparklePublications).set({ expiresAt: new Date(Date.now() + 60000) });
            await renewDistributions();
            expect(signatures.mock.lastCall![0].required).toEqual(originalKeys);
        };
        signatures.mockImplementation(async ({ bytes }) =>
            (await signSparkle(bytes)).filter((sig) =>
                originalKeys.some((k) => k.keyId === sig.keyId),
            ),
        );
        expect((await currentDelegation(db, PROJECT_ID, channel.id))?.digest).toBe(first.digest);
        await renew();
        const second = await register(2);
        expect(second.digest).not.toBe(first.digest);
        expect(await db.select().from(automationChannels)).toMatchObject([
            { channelId: channel.id, delegationSha: first.digest },
        ]);
        await renew();
        expect(signatures).toHaveBeenCalledTimes(3);
        expect(await db.select().from(sparklePublications)).toMatchObject(
            Array.from({ length: 3 }, () => ({ state: "verified", publishedAt: expect.any(Date) })),
        );
        const [config] = await db.select().from(automationChannels);
        const [file] = await db.select().from(automationFiles);
        const id = randomUUID();
        const version = "2.0.1";
        const versionCode = 201;
        await db.insert(releases).values({ ...release, id, version, versionCode });
        const approval = JSON.stringify({ ...JSON.parse(plan.approval), id, version, versionCode });
        const prepared = {
            ...plan,
            approvedBy: OWNER,
            approvalKey,
            approvalSig: sign("sha256", Buffer.from(approval), {
                key: operator.privateKey,
                dsaEncoding: "ieee-p1363",
            }).toString("base64"),
            id,
            indexBytes: "{}",
            indexSha: sha256("{}"),
            approval,
            preparation: config!.signedHead,
        };
        const head = headBytes(prepared, config!, Date.now());
        const replacement = { ...prepared, head, signatures: heads.signatures(headType, head) };
        await db.insert(automationPlans).values(replacement);
        await db.insert(artifacts).values({ ...artifact, id: randomUUID(), releaseId: id });
        await db.insert(automationFiles).values({ ...file!, planId: id });
        await db.update(automationChannels).set({ sequence: config!.sequence + 1 });
        signatures.mockImplementation(async ({ bytes, required }) =>
            required.map((key) => {
                const scheme = key.scheme as "ml-dsa-87" | "rsa-4096";
                return {
                    keyId: key.keyId,
                    scheme,
                    signature: signManifest({
                        bytes,
                        scheme,
                        domain: "sparkle",
                        privateKey: scheme === "ml-dsa-87" ? next.privateKey : rsa.privateKey,
                    }).toString("base64"),
                };
            }),
        );
        const app = createPublicApp();
        const path = "/v3/sparkle-org/sparkle-app/sparkle/stable/appcast.xml";
        const old = await (await app.request(path)).text();
        expect(old).toContain(release.id);
        await prepareDistribution(replacement, settings);
        await db
            .update(sparklePublications)
            .set({ signaturePolicySnapshot: { required: originalKeys } })
            .where(eq(sparklePublications.releaseId, id));
        await finishDistribution(replacement);
        expect(await db.select().from(automationChannels)).toMatchObject([
            { currentId: release.id, delegationSha: first.digest },
        ]);
        expect(await (await app.request(path)).text()).toBe(old);
        await db
            .update(automationPlans)
            .set({ state: "releasing" })
            .where(eq(automationPlans.id, id));
        await prepareDistribution(replacement, settings);
        await finishDistribution(replacement);
        expect(await db.select().from(automationChannels)).toMatchObject([
            { currentId: id, delegationSha: second.digest },
        ]);
        expect(await (await app.request(path)).text()).toContain(id);
        expect(await (await app.request(`${path}?release_id=${release.id}`)).text()).toBe(old);
    }, 60_000);

    it("serves external notes for a published channel version before the Appcast is available", async () => {
        const { release } = await seedSparkleProject();
        const app = createPublicApp();
        const path = `/v3/sparkle-org/sparkle-app/sparkle/notes/${release.id}/zh-CN.html`;
        expect((await app.request(path)).status).toBe(404);

        await getDb()
            .update(automationPlans)
            .set({ state: "published", publishedAt: new Date() })
            .where(eq(automationPlans.id, release.id));
        expect((await app.request(path)).status).toBe(200);
    });

    it.skipIf(!process.env.S3_ENDPOINT)(
        "prepares appcast XML, rejects cross-domain manifest signature, activates, serves signed feed + CSP notes, renews, and pauses",
        async () => {
            const { channel, release, artifact, plan, settings, archiveSignature } =
                await seedSparkleProject();
            const longLocale = "en-US-u-ca-gregory";
            await getDb()
                .update(projects)
                .set({ supportedLocales: ["zh-CN", longLocale] })
                .where(eq(projects.id, PROJECT_ID));
            await getDb().insert(releaseNotes).values({
                releaseId: release.id,
                locale: longLocale,
                notesMarkdown: "Extended locale notes",
            });
            vi.spyOn(distributionSigning, "signAppcast")
                .mockImplementationOnce(({ bytes }) => signSparkle(bytes, "manifest"))
                .mockImplementation(({ bytes }) => signSparkle(bytes));
            await expect(prepareDistribution(plan, settings)).rejects.toMatchObject({
                code: "SIGNATURE_INVALID",
            });
            await prepareDistribution(plan, settings);
            const publicApp = createPublicApp();
            const notesPath = `/v3/sparkle-org/sparkle-app/sparkle/notes/${release.id}/zh-CN.html`;
            expect((await publicApp.request(notesPath)).status).toBe(404);
            await getDb().transaction((tx) => activateDistribution(tx, plan, settings));
            const getLatest = async () =>
                (await listSparklePublications(OWNER, ORG_ID, PROJECT_ID, channel.id))[0]!;
            const activated = await getLatest();
            expect(activated.publishedAt).toBeTruthy();

            const appcastRes = await publicApp.request(
                "/v3/sparkle-org/sparkle-app/sparkle/stable/appcast.xml",
            );
            expect(appcastRes.status).toBe(200);
            expect(appcastRes.headers.get("content-type")).toContain("application/xml");
            const linkHeader = appcastRes.headers.get("link") ?? "";
            expect(linkHeader).toContain(".xml.mldsa");
            expect(linkHeader).toContain(".xml.rsa");

            const xmlText = await appcastRes.text();
            const xmlBytes = new TextEncoder().encode(xmlText);
            const extendedPath = notesPath.replace("zh-CN", longLocale);
            expect(xmlText).toContain(extendedPath);
            expect(await (await publicApp.request(extendedPath)).text()).toContain(
                "Extended locale notes",
            );
            expect(xmlText).not.toContain("SUPublicEDKey");
            expect(xmlText).toContain(`sparkle:edSignature="${archiveSignature}"`);
            expect(xmlText).toContain("<sparkle:version>2000</sparkle:version>");
            expect(xmlText).toContain(
                "<sparkle:hardwareRequirements>arm64</sparkle:hardwareRequirements>",
            );
            expect(xmlText).toContain(`deploymentId="${release.id}"`);
            expect(xmlText).toContain(`https://dl.example.com/${artifact.objectKey}`);
            expect(xmlText).toContain(`https://jp.cdn.test/${artifact.objectKey}`);

            const mldsaRes = await publicApp.request(
                `/v3/sparkle-org/sparkle-app/sparkle/publications/${activated.sha256}.xml.mldsa`,
            );
            const rsaRes = await publicApp.request(
                `/v3/sparkle-org/sparkle-app/sparkle/publications/${activated.sha256}.xml.rsa`,
            );
            expect(mldsaRes.status).toBe(200);
            expect(rsaRes.status).toBe(200);

            const activeKeys = await activeSparkleKeyRows();
            const mldsaKey = activeKeys.find((k) => k.scheme === "ml-dsa-87")!;
            const rsaKey = activeKeys.find((k) => k.scheme === "rsa-4096")!;
            expect(
                verifyManifestSignature({
                    bytes: xmlBytes,
                    scheme: "ml-dsa-87",
                    publicKeyDer: mldsaKey.publicKeyDer,
                    signatureBase64: Buffer.from(await mldsaRes.arrayBuffer()).toString("base64"),
                    domain: "sparkle",
                }),
            ).toBe(true);
            expect(
                verifyManifestSignature({
                    bytes: xmlBytes,
                    scheme: "rsa-4096",
                    publicKeyDer: rsaKey.publicKeyDer,
                    signatureBase64: Buffer.from(await rsaRes.arrayBuffer()).toString("base64"),
                    domain: "sparkle",
                }),
            ).toBe(true);

            const notesRes = await publicApp.request(notesPath);
            expect(notesRes.status).toBe(200);
            expect(notesRes.headers.get("content-security-policy")).toContain("default-src 'none'");
            const notesHtml = await notesRes.text();
            expect(notesHtml).toContain("PQC Sparkle ready");
            expect(notesHtml).not.toContain("<script");

            const db = getDb();
            await db
                .update(automationChannels)
                .set({ currentId: release.id })
                .where(eq(automationChannels.channelId, channel.id));
            await db
                .update(sparklePublications)
                .set({ expiresAt: new Date(Date.now() + 1000) })
                .where(eq(sparklePublications.id, activated.id));
            await renewDistributions();
            const verifiedRenewal = await getLatest();
            expect(verifiedRenewal.kind).toBe("renewal");
            expect(verifiedRenewal.publishedAt).toBeTruthy();
            const renewedAppcastRes = await publicApp.request(
                "/v3/sparkle-org/sparkle-app/sparkle/stable/appcast.xml",
            );
            expect(renewedAppcastRes.headers.get("etag")).toBe(`"${verifiedRenewal.sha256}"`);

            await db
                .update(automationChannels)
                .set({ paused: true })
                .where(eq(automationChannels.channelId, channel.id));
            await renewDistributions();

            const pausedAppcastRes = await publicApp.request(
                "/v3/sparkle-org/sparkle-app/sparkle/stable/appcast.xml",
            );
            expect(pausedAppcastRes.status).toBe(200);
            const pausedXml = await pausedAppcastRes.text();
            expect(pausedXml).not.toContain("<item>");
            expect(pausedXml).toContain('kind="pause"');

            const allPubs = await listSparklePublications(OWNER, ORG_ID, PROJECT_ID, channel.id);
            expect(allPubs.length).toBe(3);
            await db
                .update(sparklePublications)
                .set({ expiresAt: new Date(Date.now() - 1000) })
                .where(eq(sparklePublications.id, allPubs[0]!.id));
            const expired = await publicApp.request(
                "/v3/sparkle-org/sparkle-app/sparkle/stable/appcast.xml?arch=arm64",
            );
            expect(expired.status).toBe(404);
            expect(
                (
                    await publicApp.request(
                        `/v3/sparkle-org/sparkle-app/sparkle/publications/${allPubs[0]!.sha256}.xml`,
                    )
                ).status,
            ).toBe(200);
        },
    );
});
