import { getDb } from "@/infrastructure/db";
import {
    artifacts,
    jobs,
    objectMirrorStates,
    releases,
    signingKeys,
    storageMirrors,
} from "@/infrastructure/db/schema";
import { signManifest, verifyManifestSignature } from "@/infrastructure/signing/manifest";
import { claimJob, completeJob } from "@/modules/jobs/service";
import { createSigningKey } from "@/modules/signing/service";
import {
    activateSparklePublication,
    createSparklePausePreparation,
    createSparklePreparation,
    getSparklePublicationContent,
    listSparklePublications,
    renewSparklePublication,
    submitSparkleSignatures,
    upsertSparkleArtifactMetadata,
    upsertSparkleConfig,
} from "@/modules/sparkle/service";
import { createPublicApp } from "@/server/public-app";
import { and, desc, eq } from "drizzle-orm";
import { generateKeyPairSync } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { processPrepareSparkle } from "../../worker/processors/prepare-sparkle";

import {
    addChannel,
    addMember,
    addTarget,
    createOrganization,
    createProject,
    createUser,
    truncateAll,
} from "../helpers/db";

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

    const objectKey = `published/${PROJECT_ID}/${"d".repeat(64)}/SparkleApp-2.0.0-arm64.zip`;
    const [artifact] = await getDb()
        .insert(artifacts)
        .values({
            organizationId: ORG_ID,
            projectId: PROJECT_ID,
            releaseId: release!.id,
            targetId: target.id,
            fileName: "SparkleApp-2.0.0-arm64.zip",
            objectKey,
            declaredSha256: "d".repeat(64),
            verifiedSha256: "d".repeat(64),
            declaredSize: 2048,
            verifiedSize: 2048,
            format: "zip",
            state: "verified",
            verifiedAt: new Date(),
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
    await getDb().insert(objectMirrorStates).values({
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

    await upsertSparkleArtifactMetadata(
        OWNER,
        ORG_ID,
        PROJECT_ID,
        artifact!.id,
        {
            sparkleVersion: "2000",
            shortVersionString: "2.0.0",
            minMacosVersion: "14.0",
            installationType: "application",
            criticalUpdate: true,
            appleTeamId: "TEAM123456",
        },
        null,
    );

    return { target, channel, release: release!, artifact: artifact! };
}

async function runLatestPrepareSparkleJob() {
    const db = getDb();
    const [job] = await db
        .select()
        .from(jobs)
        .where(and(eq(jobs.projectId, PROJECT_ID), eq(jobs.kind, "prepare_sparkle")))
        .orderBy(desc(jobs.createdAt))
        .limit(1);
    expect(job).toBeTruthy();
    const claimed = await claimJob({ jobId: job!.id, generation: 1, workerId: "test-worker" });
    expect(claimed).not.toBeNull();
    const context = {
        jobId: job!.id,
        generation: 1,
        workerId: "test-worker",
        projectId: PROJECT_ID,
        organizationId: ORG_ID,
        payload: job!.payload,
    };
    const result = await processPrepareSparkle(context);
    if (job!.payload.kind === "release") {
        await expect(processPrepareSparkle({
            ...context,
            payload: { ...context.payload, kind: "pause", releaseId: null },
        })).rejects.toMatchObject({ code: "SPARKLE_SEQUENCE_CONFLICT" });
    }
    await completeJob({ jobId: job!.id, generation: 1, result });
    return String(result.publicationId);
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

async function signSparkle(publicationId: string, domain: "sparkle" | "manifest" = "sparkle") {
    const content = await getSparklePublicationContent(OWNER, ORG_ID, PROJECT_ID, publicationId);
    const active = await activeSparkleKeyRows();
    const signatures = active.map((key) => (
        {
            scheme: key.scheme as "ml-dsa-87" | "rsa-4096",
            keyId: key.keyId,
            signature: signManifest({
                bytes: content.bytes,
                scheme: key.scheme as "ml-dsa-87" | "rsa-4096",
                privateKey: privateKeys.get(key.scheme as "ml-dsa-87" | "rsa-4096")!,
                domain,
            }).toString("base64"),
        }
    ));
    return submitSparkleSignatures(OWNER, ORG_ID, PROJECT_ID, publicationId, signatures, null);
}

describe.skipIf(!process.env.S3_ENDPOINT)("Sparkle integration", () => {
    beforeEach(async () => {
        await truncateAll();
    });

    it(
        "prepares appcast XML, rejects cross-domain manifest signature, activates, serves signed feed + CSP notes, renews, and pauses",
        async () => {
            const { channel, release } = await seedSparkleProject();

            const prep = await createSparklePreparation(
                OWNER,
                ORG_ID,
                PROJECT_ID,
                { channelId: channel.id, releaseId: release.id },
                null,
            );
            expect(prep.items).toHaveLength(1);

            const pubId = await runLatestPrepareSparkleJob();

            // Cross-domain signature from apiv3-manifest-v1 MUST be rejected
            await expect(signSparkle(pubId, "manifest")).rejects.toMatchObject({
                code: "SIGNATURE_INVALID",
            });

            const verified = await signSparkle(pubId, "sparkle");
            expect(verified.state).toBe("verified");

            const activated = await activateSparklePublication(
                OWNER,
                ORG_ID,
                PROJECT_ID,
                pubId,
                null,
            );
            expect(activated.publishedAt).toBeTruthy();

            const publicApp = createPublicApp();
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
            expect(xmlText).not.toContain("SUPublicEDKey");
            expect(xmlText).not.toContain("sparkle:edSignature");
            expect(xmlText).toContain(
                "<sparkle:hardwareRequirements>arm64</sparkle:hardwareRequirements>");
            expect(xmlText).toContain("https://dl.example.com/published/");
            expect(xmlText).toContain("https://jp.cdn.test/published/");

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

            // External sanitized HTML notes
            const notesRes = await publicApp.request(
                `/v3/sparkle-org/sparkle-app/sparkle/notes/${release.id}/zh-CN.html`,
            );
            expect(notesRes.status).toBe(200);
            expect(notesRes.headers.get("content-security-policy")).toContain("default-src 'none'");
            const notesHtml = await notesRes.text();
            expect(notesHtml).toContain("PQC Sparkle ready");
            expect(notesHtml).not.toContain("<script");

            // Renewal atomically swaps live pointer upon verification
            const renewal = await renewSparklePublication(OWNER, ORG_ID, PROJECT_ID, pubId, null);
            expect(renewal.kind).toBe("renewal");
            const verifiedRenewal = await signSparkle(renewal.id, "sparkle");
            expect(verifiedRenewal.publishedAt).toBeTruthy();
            const renewedAppcastRes = await publicApp.request(
                "/v3/sparkle-org/sparkle-app/sparkle/stable/appcast.xml",
            );
            expect(renewedAppcastRes.headers.get("etag")).toBe(`"${verifiedRenewal.sha256}"`);

            // Pause feed removes <item>
            await createSparklePausePreparation(OWNER, ORG_ID, PROJECT_ID, channel.id, {}, null);
            const pausePubId = await runLatestPrepareSparkleJob();
            await signSparkle(pausePubId, "sparkle");
            await activateSparklePublication(OWNER, ORG_ID, PROJECT_ID, pausePubId, null);

            const pausedAppcastRes = await publicApp.request(
                "/v3/sparkle-org/sparkle-app/sparkle/stable/appcast.xml",
            );
            expect(pausedAppcastRes.status).toBe(200);
            const pausedXml = await pausedAppcastRes.text();
            expect(pausedXml).not.toContain("<item>");
            expect(pausedXml).toContain("kind=\"pause\"");

            const allPubs = await listSparklePublications(OWNER, ORG_ID, PROJECT_ID, channel.id);
            expect(allPubs.length).toBe(3);
        },
    );
});
