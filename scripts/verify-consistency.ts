import { closeDatabase, getDb } from "@/infrastructure/db";
import {
    artifacts,
    channelManifestPointers,
    deltaPatches,
    manifestPublications,
    objectSignatures,
    signingKeys,
} from "@/infrastructure/db/schema";
import {
    MANIFEST_SCHEMES,
    type ManifestScheme,
    verifyManifestSignature,
} from "@/infrastructure/signing/manifest";
import { getStorageBucket, headObject, readObjectBytes } from "@/infrastructure/storage/s3";
import { config as loadDotenv } from "dotenv";
import { and, eq } from "drizzle-orm";
import { createHash } from "node:crypto";

if (process.env.NODE_ENV !== "production") {
    loadDotenv({ quiet: true });
}

type Issue = {
    scope: "pointer" | "manifest" | "signature" | "artifact" | "patch";
    id: string;
    detail: string;
};

async function main(): Promise<void> {
    const db = getDb();
    const bucket = getStorageBucket();
    const issues: Issue[] = [];

    console.log("Checking channel_manifest_pointers & active manifest publications...");
    const pointers = await db
        .select({
            channelId: channelManifestPointers.channelId,
            targetId: channelManifestPointers.targetId,
            publicationId: channelManifestPointers.publicationId,
            state: manifestPublications.state,
            objectKey: manifestPublications.objectKey,
            sha256: manifestPublications.sha256,
            projectId: manifestPublications.projectId,
            expiresAt: manifestPublications.expiresAt,
            signaturePolicySnapshot: manifestPublications.signaturePolicySnapshot,
        })
        .from(channelManifestPointers)
        .innerJoin(
            manifestPublications,
            eq(manifestPublications.id, channelManifestPointers.publicationId),
        );

    for (const pointer of pointers) {
        if (pointer.state !== "verified") {
            issues.push({
                scope: "pointer",
                id: `${pointer.channelId}:${pointer.targetId}`,
                detail: `Pointer targets publication ${pointer.publicationId} in state=${pointer.state} (expected verified)`,
            });
        }
        if (pointer.expiresAt.getTime() <= Date.now()) {
            issues.push({
                scope: "manifest",
                id: pointer.publicationId,
                detail: `Active manifest expired at ${pointer.expiresAt.toISOString()}`,
            });
        }

        let manifestBytes: Uint8Array;
        try {
            manifestBytes = await readObjectBytes({ bucket, key: pointer.objectKey });
        } catch (error) {
            issues.push({
                scope: "manifest",
                id: pointer.publicationId,
                detail: `Missing or unreadable S3 manifest ${pointer.objectKey}: ${error
                                                                                   instanceof Error
                    ? error.message
                    : String(error)}`,
            });
            continue;
        }

        const actualSha = createHash("sha256").update(manifestBytes).digest("hex");
        if (actualSha !== pointer.sha256) {
            issues.push({
                scope: "manifest",
                id: pointer.publicationId,
                detail: `SHA-256 mismatch for ${pointer.objectKey}: expected ${pointer.sha256}, actual ${actualSha}`,
            });
        }

        const signatures = await db
            .select({
                scheme: objectSignatures.scheme,
                keyId: objectSignatures.keyId,
                signatureBase64: objectSignatures.signatureBase64,
                publicKeyDer: signingKeys.publicKeyDer,
                keyState: signingKeys.state,
            })
            .from(objectSignatures)
            .leftJoin(
                signingKeys,
                and(
                    eq(signingKeys.projectId, objectSignatures.projectId),
                    eq(signingKeys.scheme, objectSignatures.scheme),
                    eq(signingKeys.keyId, objectSignatures.keyId),
                ),
            )
            .where(eq(objectSignatures.publicationId, pointer.publicationId));

        const validSignatureKeys = new Set<string>();
        for (const scheme of MANIFEST_SCHEMES) {
            const matching = signatures.filter((sig) => sig.scheme === scheme);
            if (matching.length === 0) {
                issues.push({
                    scope: "signature",
                    id: pointer.publicationId,
                    detail: `Missing required ${scheme} detached signature`,
                });
                continue;
            }
            let anyValid = false;
            for (const sig of matching) {
                if (!sig.publicKeyDer) {
                    issues.push({
                        scope: "signature",
                        id: pointer.publicationId,
                        detail: `Signature references unregistered ${scheme} key ${sig.keyId}`,
                    });
                    continue;
                }
                if (sig.keyState === "revoked") {
                    issues.push({
                        scope: "signature",
                        id: pointer.publicationId,
                        detail: `Active manifest signed by revoked ${scheme} key ${sig.keyId}`,
                    });
                    continue;
                }
                const valid = verifyManifestSignature({
                    bytes: manifestBytes,
                    scheme: scheme as ManifestScheme,
                    publicKeyDer: sig.publicKeyDer,
                    signatureBase64: sig.signatureBase64,
                });
                if (!valid) {
                    issues.push({
                        scope: "signature",
                        id: pointer.publicationId,
                        detail: `Cryptographic verification failed for ${scheme} key ${sig.keyId}`,
                    });
                } else {
                    anyValid = true;
                    validSignatureKeys.add(`${scheme}:${sig.keyId}`);
                }
            }
            if (!anyValid) {
                issues.push({
                    scope: "signature",
                    id: pointer.publicationId,
                    detail: `No valid non-revoked ${scheme} signature found`,
                });
            }
        }

        const policy = pointer.signaturePolicySnapshot as {
            required?: Array<{ scheme?: string; keyId?: string }>;
        } | null;
        for (const req of policy?.required ?? []) {
            if (!req.scheme || !req.keyId) {
                continue;
            }
            if (!validSignatureKeys.has(`${req.scheme}:${req.keyId}`)) {
                issues.push({
                    scope: "signature",
                    id: pointer.publicationId,
                    detail: `Missing valid signature required by policy snapshot: ${req.scheme}:${req.keyId}`,
                });
            }
        }
    }

    console.log("Checking verified artifacts in S3...");
    const verifiedArtifacts = await db
        .select({
            id: artifacts.id,
            objectKey: artifacts.objectKey,
            verifiedSize: artifacts.verifiedSize,
        })
        .from(artifacts)
        .where(eq(artifacts.state, "verified"));

    for (const artifact of verifiedArtifacts) {
        if (!artifact.objectKey) {
            issues.push({
                scope: "artifact",
                id: artifact.id,
                detail: "Verified artifact has null objectKey",
            });
            continue;
        }
        try {
            const meta = await headObject({ bucket, key: artifact.objectKey });
            if (!meta) {
                issues.push({
                    scope: "artifact",
                    id: artifact.id,
                    detail: `Missing S3 object ${artifact.objectKey}`,
                });
            } else if (artifact.verifiedSize !== null && meta.size !== artifact.verifiedSize) {
                issues.push({
                    scope: "artifact",
                    id: artifact.id,
                    detail: `Size mismatch for ${artifact.objectKey}: DB=${artifact.verifiedSize}, S3=${meta.size}`,
                });
            }
        } catch (error) {
            issues.push({
                scope: "artifact",
                id: artifact.id,
                detail: `S3 HEAD failed for ${artifact.objectKey}: ${error instanceof Error
                    ? error.message
                    : String(error)}`,
            });
        }
    }

    console.log("Checking verified delta patches in S3...");
    const verifiedPatches = await db
        .select({
            id: deltaPatches.id,
            objectKey: deltaPatches.objectKey,
            size: deltaPatches.size,
        })
        .from(deltaPatches)
        .where(eq(deltaPatches.state, "verified"));

    for (const patch of verifiedPatches) {
        if (!patch.objectKey) {
            issues.push({
                scope: "patch",
                id: patch.id,
                detail: "Verified delta patch has null objectKey",
            });
            continue;
        }
        try {
            const meta = await headObject({ bucket, key: patch.objectKey });
            if (!meta) {
                issues.push({
                    scope: "patch",
                    id: patch.id,
                    detail: `Missing S3 patch object ${patch.objectKey}`,
                });
            } else if (meta.size !== patch.size) {
                issues.push({
                    scope: "patch",
                    id: patch.id,
                    detail: `Size mismatch for ${patch.objectKey}: DB=${patch.size}, S3=${meta.size}`,
                });
            }
        } catch (error) {
            issues.push({
                scope: "patch",
                id: patch.id,
                detail: `S3 HEAD failed for ${patch.objectKey}: ${error instanceof Error
                    ? error.message
                    : String(error)}`,
            });
        }
    }

    console.log(
        `Consistency check complete: ${pointers.length} pointers, ${verifiedArtifacts.length} artifacts, ${verifiedPatches.length} patches checked.`,
    );

    if (issues.length > 0) {
        console.error(`Found ${issues.length} consistency issue(s):`);
        for (const issue of issues) {
            console.error(`  [${issue.scope}] ${issue.id}: ${issue.detail}`);
        }
        process.exitCode = 1;
    } else {
        console.log("All PostgreSQL <-> S3 <-> signature consistency checks passed.");
    }
}

main()
    .catch((error) => {
        console.error(error);
        process.exitCode = 1;
    })
    .finally(async () => {
        await closeDatabase();
    });
