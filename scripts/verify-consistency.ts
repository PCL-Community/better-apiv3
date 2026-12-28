import { closeDatabase, type Database, getDb } from "@/infrastructure/db";
import {
    type Artifact,
    artifacts,
    type AutomationChannel,
    automationChannels,
    automationFiles,
    type AutomationPlan,
    automationPlans,
    channelRepoPointers,
    channels,
    channelSparklePointers,
    projects,
    projectTargets,
    releases,
    repoPackages,
    repoPublicationFiles,
    repoPublications,
    signingKeys,
    sparklePublications,
    sparkleSignatures,
} from "@/infrastructure/db/schema";
import {
    MANIFEST_SCHEMES,
    parseSigningPublicKey,
    verifyManifestSignature,
} from "@/infrastructure/signing/manifest";
import {
    inspectOpenPgpPublicKey,
    verifyClearsignedInRelease,
    verifyDetachedOpenPgpSignature,
} from "@/infrastructure/signing/openpgp";
import { sparkleSignatureKey } from "@/infrastructure/storage/keys";
import { headObject, readObjectBytes, readObjectStream } from "@/infrastructure/storage/s3";
import {
    type Approval,
    digest,
    type FileInfo,
    fileSchema,
    headType,
    parseApproval,
    settingsSchema,
    sha256,
    signatureSchema,
    targetKey,
    verifyHead,
} from "@/modules/automation/protocol";
import { config as loadDotenv } from "dotenv";
import { and, eq, gt, isNotNull, isNull, or } from "drizzle-orm";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";

if (process.env.NODE_ENV !== "production") {
    loadDotenv({ quiet: true });
}

type Reader = Pick<Database, "select">;
type FileRow = Pick<typeof automationFiles.$inferSelect, "name" | "objectKey" | "targetId"> & {
    meta: FileInfo;
};
type Scope = Pick<Approval, "orgId" | "projectId" | "project" | "channelId" | "channel">;

const full = process.argv.includes("--full");
const objects = new Map<string, { size: number; sha256: string }>();
let issues = 0;

async function check(id: string, run: () => void | Promise<void>) {
    try {
        await run();
    } catch (error) {
        issues++;
        console.error(`  [${id}] ${error instanceof Error ? error.message : String(error)}`);
    }
}

function expectObject(key: string, size: number, hash: string) {
    const saved = objects.get(key);
    assert(
        !saved || (saved.size === size && saved.sha256 === hash),
        `Conflicting sizes or SHA-256 digests for ${key}`,
    );
    objects.set(key, { size, sha256: hash });
}

async function checkObjects() {
    console.log(`Checking ${objects.size} S3 objects by ${full ? "size and SHA-256" : "size"}...`);
    for (const [key, expected] of objects) {
        await check(key, async () => {
            if (!full) {
                const meta = await headObject({ key });
                assert(meta, "Missing S3 object");
                assert(
                    meta.size === expected.size,
                    `Size mismatch: DB=${expected.size}, S3=${meta.size}`,
                );
                return;
            }
            const hash = createHash("sha256");
            const stream = await readObjectStream({ key });
            let size = 0;
            await stream.pipeTo(
                new WritableStream({
                    write(chunk) {
                        size += chunk.byteLength;
                        assert(size <= expected.size, "Object larger than expected");
                        hash.update(chunk);
                    },
                }),
            );
            assert(size === expected.size, `Size mismatch: DB=${expected.size}, S3=${size}`);
            assert(hash.digest("hex") === expected.sha256, "SHA-256 mismatch");
        });
    }
}

const envelopeSchema = z.strictObject({
    payloadType: z.literal(headType),
    payload: z.base64().max(4096),
    signatures: z.array(signatureSchema).length(2),
});

function checkHead(config: AutomationChannel, plan: AutomationPlan, scope: Scope) {
    const settings = settingsSchema.parse(config.liveSettings ?? config.settings);
    const envelope = envelopeSchema.parse(config.signedHead);
    const bytes = Buffer.from(envelope.payload, "base64").toString("utf8");
    assert(Buffer.from(bytes).toString("base64") === envelope.payload, "Invalid head encoding");
    for (const key of settings.keys) {
        const signature = envelope.signatures.find((s) => s.keyid === key.keyid);
        assert(signature, `Missing ${key.algorithm} signature for ${key.keyid}`);
        verifyHead(bytes, signature, settings);
    }

    const { issuedAt, expiresAt, sequence, operation, ...binding } = JSON.parse(bytes);
    const approval = parseApproval(plan.approval);
    assert(plan.indexBytes && plan.indexSha, "Missing index");
    assert(
        isDeepStrictEqual(binding, {
            ...scope,
            epoch: settings.epoch,
            policyVersion: settings.policyVersion,
            releaseId: plan.id,
            authorizationSha256: sha256(plan.approval),
            index: { sha256: plan.indexSha, bytes: Buffer.byteLength(plan.indexBytes) },
        }),
        "Head does not match the channel policy, release, approval or index",
    );
    assert(
        approval.epoch === settings.epoch
            && approval.policyVersion === settings.policyVersion
            && approval.commit === config.lastCommit,
        "Channel policy or commit differs from the published approval",
    );
    assert(
        config.paused ? operation === "pause" : operation === "publish" || operation === "renew",
        "Head operation does not match the channel state",
    );
    assert(
        Number.isSafeInteger(sequence) && sequence > 0 && sequence <= config.sequence,
        "Invalid head sequence",
    );
    const issued = Date.parse(z.iso.datetime().parse(issuedAt));
    const expires = Date.parse(z.iso.datetime().parse(expiresAt));
    assert(issued < expires && issued <= Date.now() + 30_000, "Invalid head issuance time");
    assert(expires > Date.now(), `Head expired at ${expiresAt}`);

    // A renewal or pause replaces the plan's signing inputs before the public head changes.
    if (plan.state === "published") {
        assert(
            plan.head === bytes && isDeepStrictEqual(plan.signatures, envelope.signatures),
            "Published plan and channel head differ",
        );
    }
}

function checkIndex(
    plan: AutomationPlan,
    approval: Approval,
    scope: Scope,
    files: FileRow[],
    products: Artifact[],
    patches: Map<string, z.infer<typeof patchSchema>>,
) {
    assert(
        plan.indexBytes && sha256(plan.indexBytes) === plan.indexSha,
        "Missing or corrupt index",
    );
    const { repositoryId, commit, version, versionCode, changes } = approval;
    const { targets, files: entries, ...header } = JSON.parse(plan.indexBytes);
    assert(
        isDeepStrictEqual(header, {
            ...scope,
            releaseId: plan.id,
            repositoryId,
            commit,
            version,
            versionCode,
            changes,
        }),
        "Index does not match the approved release",
    );
    assert(Array.isArray(entries) && entries.length === files.length, "Index file count mismatch");
    const required = new Set(approval.targets.map(targetKey));
    assert(
        Array.isArray(targets)
            && targets.length === required.size
            && products.length === required.size,
        "Approved target, index and artifact counts differ",
    );
    for (const file of files) {
        const { target, ...info } = file.meta;
        const entry = entries.find((item) => item.name === file.name);
        if (info.publish && info.name.endsWith(".dmg")) {
            assert(
                entry?.url?.startsWith("https://") && entry.url.endsWith(`/${file.objectKey}`),
                "Unexpected installer URL",
            );
        }
        assert(
            isDeepStrictEqual(
                entry,
                info.publish && info.name.endsWith(".dmg") ? { ...info, url: entry.url } : info,
            ) && file.objectKey === `automation/${scope.projectId}/${info.sha256}/${info.name}`,
            `File metadata differs from index or object key for ${file.name}`,
        );
        if (!target) {
            continue;
        }
        assert(required.delete(targetKey(target)), `Unexpected target for ${file.name}`);
        const artifact = products.find((item) => item.targetId === file.targetId);
        assert(
            artifact?.fileName === info.name
                && artifact.projectId === scope.projectId
                && artifact.organizationId === scope.orgId
                && artifact.objectKey === file.objectKey
                && artifact.sha256 === info.sha256
                && artifact.size === info.bytes
                && artifact.format === target.format,
            `Missing or inconsistent artifact for ${file.name}`,
        );
        const indexed = targets.find((item) => item.name === file.name);
        assert(
            indexed
                && targetKey(indexed) === targetKey(target)
                && indexed.format === target.format
                && indexed.sha256 === info.sha256
                && indexed.bytes === info.bytes
                && indexed.url.startsWith("https://")
                && indexed.url.endsWith(`/${file.objectKey}`),
            `Index target differs from file ${file.name}`,
        );
        for (const patch of indexed.patches ?? []) {
            assert(
                patch.targetSha256 === indexed.sha256
                    && isDeepStrictEqual(patches.get(patch.name), patch),
                "Delta does not match its published target",
            );
            patches.delete(patch.name);
        }
    }
    assert(!patches.size, "Unreferenced delta");
    assert(!required.size, "Missing approved target files");
}

const patchSchema = z.strictObject({
    name: z.string(),
    size: z.int().positive(),
    sha256: digest,
    baseSha256: digest,
    targetSha256: digest,
    urls: z.array(z.url({ protocol: /^https$/ })).length(1),
});

async function checkAutomation(db: Reader) {
    const configs = await db
        .select({
            config: automationChannels,
            scope: {
                orgId: channels.organizationId,
                projectId: channels.projectId,
                project: projects.slug,
                channelId: channels.id,
                channel: channels.slug,
            },
        })
        .from(automationChannels)
        .innerJoin(channels, eq(channels.id, automationChannels.channelId))
        .innerJoin(projects, eq(projects.id, channels.projectId));
    const published = await db
        .select({ plan: automationPlans, release: releases })
        .from(automationPlans)
        .innerJoin(releases, eq(releases.id, automationPlans.id))
        .where(or(isNotNull(automationPlans.publishedAt), eq(automationPlans.state, "published")));
    const plansByChannel = Map.groupBy(published, ({ plan }) => plan.channelId);
    const files = await db
        .select({
            name: automationFiles.name,
            planId: automationFiles.planId,
            metadata: automationFiles.metadata,
            derived: automationFiles.derived,
            objectKey: automationFiles.objectKey,
            size: automationFiles.size,
            targetId: automationFiles.targetId,
            target: projectTargets,
        })
        .from(automationFiles)
        .leftJoin(projectTargets, eq(projectTargets.id, automationFiles.targetId));
    const products = await db.select().from(artifacts);
    const filesByPlan = new Map<string, FileRow[]>();
    const deltas = new Map<string, Map<string, z.infer<typeof patchSchema>>>();
    for (const file of files) {
        await check(`file ${file.planId}/${file.name}`, () => {
            if (file.derived) {
                const patch = patchSchema.parse(JSON.parse(file.metadata));
                assert(
                    patch.size === file.size
                        && patch.name === file.name
                        && patch.name === `${patch.baseSha256}_${patch.targetSha256}.patch`
                        && patch.urls[0]!.endsWith(`/${file.objectKey}`)
                        && file.objectKey.endsWith(`/${patch.sha256}/${file.name}`),
                    "Invalid delta metadata",
                );
                expectObject(file.objectKey, patch.size, patch.sha256);
                const entries = deltas.get(file.planId) ?? new Map();
                entries.set(file.name, patch);
                deltas.set(file.planId, entries);
                return;
            }
            const meta = fileSchema.parse(JSON.parse(file.metadata));
            assert(meta.name === file.name && meta.bytes === file.size, "File metadata mismatch");
            expectObject(file.objectKey, file.size, meta.sha256);
            if (meta.target || file.targetId) {
                assert(
                    meta.target
                        && file.target?.delivery === "direct"
                        && targetKey(file.target) === targetKey(meta.target)
                        && file.objectKey.startsWith(`automation/${file.target.projectId}/`),
                    "File target differs from the registered project target",
                );
            }
            const entries = filesByPlan.get(file.planId) ?? [];
            entries.push({
                name: file.name,
                objectKey: file.objectKey,
                targetId: file.targetId,
                meta,
            });
            filesByPlan.set(file.planId, entries);
        });
    }
    const productsByPlan = Map.groupBy(products, (item) => item.releaseId);
    console.log(`Checking ${configs.length} channels and ${published.length} public indexes...`);
    for (const { config, scope } of configs) {
        const plans = plansByChannel.get(config.channelId) ?? [];
        if (config.currentId || config.signedHead || plans.length) {
            await check(`channel ${config.channelId}`, () => {
                const current = plans.find(({ plan }) => plan.id === config.currentId);
                assert(current?.plan.publishedAt, "No published plan for the current channel head");
                checkHead(config, current.plan, scope);
            });
        }
        for (const { plan, release } of plans) {
            await check(`index ${plan.id}`, () => {
                const approval = parseApproval(plan.approval);
                assert(
                    plan.publishedAt
                        && approval.id === plan.id
                        && release.state === "ready"
                        && approval.version === release.version
                        && approval.versionCode === release.versionCode
                        && release.versionCommit
                            === (approval.mode === "scheduled" ? approval.commit : null)
                        && release.projectId === scope.projectId
                        && release.organizationId === scope.orgId
                        && Object.entries(scope).every(
                            ([key, value]) => approval[key as keyof Scope] === value,
                        ),
                    "Approval does not match the release or channel",
                );
                checkIndex(
                    plan,
                    approval,
                    scope,
                    filesByPlan.get(plan.id) ?? [],
                    productsByPlan.get(plan.id) ?? [],
                    deltas.get(plan.id) ?? new Map(),
                );
            });
        }
    }
    for (const item of products) {
        await check(`artifact ${item.id}`, () =>
            expectObject(item.objectKey, item.size, item.sha256),
        );
    }
}

const sparklePolicy = z.object({
    scope: z.literal("sparkle_feed"),
    domain: z.literal("apiv3-sparkle-v1"),
    required: z.array(z.object({ scheme: z.enum(MANIFEST_SCHEMES), keyId: digest })).length(2),
});

async function checkSparkle(db: Reader) {
    const rows = await db
        .select({
            pointer: channelSparklePointers,
            publication: sparklePublications,
            projectId: channels.projectId,
            target: projectTargets,
        })
        .from(channelSparklePointers)
        .innerJoin(channels, eq(channels.id, channelSparklePointers.channelId))
        .innerJoin(projectTargets, eq(projectTargets.id, channelSparklePointers.targetId))
        .leftJoin(
            sparklePublications,
            eq(sparklePublications.id, channelSparklePointers.publicationId),
        );
    console.log(`Checking ${rows.length} Sparkle appcasts...`);
    for (const { pointer, publication, projectId, target } of rows) {
        await check(`sparkle ${pointer.publicationId}`, async () => {
            assert(
                publication?.state === "verified"
                    && publication.publishedAt
                    && publication.channelId === pointer.channelId
                    && publication.projectId === projectId
                    && publication.targetId === target.id
                    && target.projectId === projectId
                    && target.platform === "macos"
                    && target.delivery === "direct",
                "Pointer does not match a verified, published appcast for this target",
            );
            assert(
                publication.expiresAt > new Date(),
                `Appcast expired at ${publication.expiresAt.toISOString()}`,
            );
            const bytes = await readObjectBytes({ key: publication.objectKey });
            assert(sha256(bytes) === publication.sha256, "Sparkle XML SHA-256 mismatch");

            const policy = sparklePolicy.parse(publication.signaturePolicySnapshot);
            const signatures = await db
                .select({
                    scheme: sparkleSignatures.scheme,
                    keyId: sparkleSignatures.keyId,
                    signatureBase64: sparkleSignatures.signatureBase64,
                    publicKeyDer: signingKeys.publicKeyDer,
                    state: signingKeys.state,
                })
                .from(sparkleSignatures)
                .innerJoin(
                    signingKeys,
                    and(
                        eq(signingKeys.projectId, sparkleSignatures.projectId),
                        eq(signingKeys.usage, "sparkle_feed"),
                        eq(signingKeys.scheme, sparkleSignatures.scheme),
                        eq(signingKeys.keyId, sparkleSignatures.keyId),
                    ),
                )
                .where(
                    and(
                        eq(sparkleSignatures.publicationId, publication.id),
                        eq(sparkleSignatures.projectId, projectId),
                    ),
                );
            for (const scheme of MANIFEST_SCHEMES) {
                const required = policy.required.find((entry) => entry.scheme === scheme);
                const sig = signatures.find(
                    (s) => s.scheme === scheme && s.keyId === required?.keyId,
                );
                assert(sig && sig.state !== "revoked", `Missing or revoked ${scheme} signature`);
                assert(
                    parseSigningPublicKey(sig.publicKeyDer, scheme).keyId === sig.keyId
                        && verifyManifestSignature({ ...sig, scheme, bytes, domain: "sparkle" }),
                    `Invalid ${scheme} signature`,
                );
                const key = sparkleSignatureKey({
                    projectId,
                    sha256: publication.sha256,
                    suffix: scheme === "ml-dsa-87" ? "mldsa" : "rsa",
                });
                const stored = await readObjectBytes({ key });
                assert(
                    Buffer.from(stored).toString("base64") === sig.signatureBase64,
                    `Signature mismatch for ${key}`,
                );
            }
        });
    }
}

async function checkRepositories(db: Reader) {
    const rows = await db
        .select({
            pointer: channelRepoPointers,
            publication: repoPublications,
            projectId: channels.projectId,
            channel: channels.slug,
        })
        .from(channelRepoPointers)
        .innerJoin(channels, eq(channels.id, channelRepoPointers.channelId))
        .leftJoin(repoPublications, eq(repoPublications.id, channelRepoPointers.publicationId));
    console.log(`Checking ${rows.length} repository snapshots...`);
    for (const { pointer, publication, projectId, channel } of rows) {
        await check(`repo ${pointer.publicationId}`, async () => {
            assert(
                publication?.state === "verified"
                    && publication.publishedAt
                    && publication.channelId === pointer.channelId
                    && publication.projectId === projectId
                    && publication.format === pointer.format
                    && (publication.repoArch ?? "__all__") === pointer.repoArchKey,
                "Pointer does not match a verified, published repository snapshot",
            );
            assert(
                publication.validUntil && publication.validUntil > new Date(),
                "Snapshot has expired or has no expiry date",
            );
            assert(publication.signingKeyId, "Snapshot is missing the signing key ID");
            const apt = pointer.format === "apt";
            const [key] = await db
                .select()
                .from(signingKeys)
                .where(
                    and(
                        eq(signingKeys.projectId, projectId),
                        eq(signingKeys.usage, apt ? "apt_repo" : "rpm_repo"),
                        eq(signingKeys.keyId, publication.signingKeyId),
                    ),
                );
            assert(key && key.state !== "revoked", "Missing or revoked repository signing key");
            assert(
                inspectOpenPgpPublicKey(key.publicKeyDer).fingerprint === key.keyId,
                "Repository key fingerprint mismatch",
            );
            const certificates = [{ keyId: key.keyId, binaryBase64: key.publicKeyDer }];
            const files = await db
                .select()
                .from(repoPublicationFiles)
                .where(eq(repoPublicationFiles.publicationId, publication.id));
            const remaining = new Map(files.map((file) => [file.logicalPath, file]));

            async function readEntry(path: string, key: string | null) {
                const file = remaining.get(path);
                assert(
                    file && file.objectKey === key,
                    `Missing or incorrect object key for ${path}`,
                );
                const bytes = await readObjectBytes({ key });
                assert(
                    file.size === bytes.byteLength && sha256(bytes) === file.sha256,
                    `Size or SHA-256 mismatch for ${key}`,
                );
                remaining.delete(path);
                return bytes;
            }

            const path = apt ? `dists/${channel}/Release` : "repodata/repomd.xml";
            const dataBytes = await readEntry(path, publication.unsignedEntryKey);
            assert(sha256(dataBytes) === publication.unsignedEntrySha256, "Entry digest mismatch");
            const signatureBytes = await readEntry(
                `${path}${apt ? ".gpg" : ".asc"}`,
                publication.detachedSigKey,
            );
            const signature = await verifyDetachedOpenPgpSignature({
                dataBytes,
                signatureBytes,
                certificates,
            });
            assert(signature.valid, signature.reason ?? "Invalid detached signature");
            if (apt) {
                const inReleaseBytes = await readEntry(
                    `dists/${channel}/InRelease`,
                    publication.signedEntryKey,
                );
                const signed = await verifyClearsignedInRelease({
                    inReleaseBytes,
                    expectedReleaseBytes: dataBytes,
                    certificates,
                });
                assert(signed.valid, signed.reason ?? "Invalid InRelease signature");
            } else {
                assert(
                    publication.signedEntryKey === publication.unsignedEntryKey,
                    "Incorrect RPM entry",
                );
            }
            for (const file of remaining.values()) {
                expectObject(file.objectKey, file.size, file.sha256);
            }
        });
    }

    const packages = await db
        .select({
            id: repoPackages.id,
            objectKey: repoPackages.objectKey,
            size: repoPackages.verifiedSize,
            sha256: repoPackages.verifiedSha256,
        })
        .from(repoPackages)
        .where(
            or(
                eq(repoPackages.state, "verified"),
                and(
                    eq(repoPackages.state, "retired"),
                    or(
                        isNull(repoPackages.deleteAfterAt),
                        gt(repoPackages.deleteAfterAt, new Date()),
                    ),
                ),
            ),
        );
    for (const pkg of packages) {
        await check(`package ${pkg.id}`, () => {
            assert(pkg.objectKey && pkg.size && pkg.sha256, "Missing package object metadata");
            expectObject(pkg.objectKey, pkg.size, pkg.sha256);
        });
    }
}

async function main() {
    const db = getDb();
    await db.transaction(checkAutomation, {
        isolationLevel: "repeatable read",
        accessMode: "read only",
    });
    await checkSparkle(db);
    await checkRepositories(db);
    await checkObjects();
    if (issues) {
        console.error(`Found ${issues} consistency issue(s).`);
        process.exitCode = 1;
    } else {
        console.log("All PostgreSQL, S3 and signature consistency checks passed.");
    }
}

main()
    .catch((error) => {
        console.error(error);
        process.exitCode = 1;
    })
    .finally(closeDatabase);
