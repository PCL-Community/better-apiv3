import { createHash } from "node:crypto";
import { z } from "zod";

export type ManifestSignatureKey = {
    scheme: "ml-dsa-87" | "rsa-4096";
    keyId: string;
};

export type ManifestPatch = {
    name: string;
    sha256: string;
    size: number;
    baseSha256: string;
    targetSha256: string;
    urls: string[];
};

export type BuildManifestInput = {
    deploymentId: string;
    deploymentSequence: number;
    publicationSequence: number;
    releaseId: string;
    releaseVersion: string;
    releaseVersionCode: number;
    releaseCreatedAt: Date;
    channelSlug: string;
    target: {
        platform: string;
        arch: string;
        packageFormat: string;
        delivery: string;
    };
    artifact: {
        fileName: string;
        format: string;
        sha256: string;
        size: number;
    };
    downloads: string[];
    patches: ManifestPatch[];
    keys: ManifestSignatureKey[];
    expiresAt: Date;
    changelog: string;
    preparedAt: Date;
};

const httpsUrlSchema = z.url().refine((value) => value.startsWith("https://"));
const sha256Schema = z.string().regex(/^[0-9a-f]{64}$/);

export const ManifestPatchSchema = z.object({
    name: z.string().regex(/^[0-9a-f]{64}_[0-9a-f]{64}\.patch$/),
    sha256: sha256Schema,
    size: z.number().int().positive(),
    baseSha256: sha256Schema,
    targetSha256: sha256Schema,
    urls: z.array(httpsUrlSchema).min(1),
});

export const ManifestSchema = z
    .object({
        schemaVersion: z.literal(1),
        deployment: z.object({
            id: z.uuid(),
            sequence: z.number().int().positive(),
            publicationSequence: z.number().int().positive(),
            releaseId: z.uuid(),
            publishedAt: z.iso.datetime(),
        }),
        target: z.object({
            platform: z.enum(["windows", "linux", "macos"]),
            arch: z.enum(["x64", "arm64", "universal"]),
            packageFormat: z.string(),
            delivery: z.literal("direct"),
        }),
        expiresAt: z.iso.datetime(),
        signaturePolicy: z.object({
            scope: z.literal("manifest"),
            required: z.array(
                z.object({
                    scheme: z.enum(["ml-dsa-87", "rsa-4096"]),
                    keyId: sha256Schema,
                }),
            ),
        }),
        asset: z.object({
            fileName: z.string().min(1).max(255),
            format: z.enum(["single_file", "zip", "tar_gz"]),
            version: z.object({
                channel: z.string(),
                name: z.string(),
                code: z.number().int(),
            }),
            releasedAt: z.iso.datetime(),
            downloads: z.array(httpsUrlSchema).min(1),
            patches: z.array(ManifestPatchSchema),
            sha256: sha256Schema,
            size: z.number().int().positive(),
            changelog: z.string(),
        }),
    })
    .superRefine((value, ctx) => {
        for (const [index, patch] of value.asset.patches.entries()) {
            if (patch.targetSha256 !== value.asset.sha256) {
                ctx.addIssue({
                    code: "custom",
                    path: ["asset", "patches", index, "targetSha256"],
                    message: "补丁目标哈希与资产哈希不一致",
                });
            }
            if (patch.name !== `${patch.baseSha256}_${patch.targetSha256}.patch`) {
                ctx.addIssue({
                    code: "custom",
                    path: ["asset", "patches", index, "name"],
                    message: "补丁文件名与 baseSha256/targetSha256 不一致",
                });
            }
        }
    });

export type Manifest = z.infer<typeof ManifestSchema>;

export const PauseManifestSchema = z.object({
    schemaVersion: z.literal(1),
    paused: z.literal(true),
    deployment: z.object({
        id: z.uuid(),
        sequence: z.number().int().positive(),
        publicationSequence: z.number().int().positive(),
        releaseId: z.null(),
        publishedAt: z.iso.datetime(),
    }),
    target: z.object({
        platform: z.enum(["windows", "linux", "macos"]),
        arch: z.enum(["x64", "arm64", "universal"]),
        packageFormat: z.string(),
        delivery: z.literal("direct"),
    }),
    expiresAt: z.iso.datetime(),
    signaturePolicy: z.object({
        scope: z.literal("manifest"),
        required: z.array(
            z.object({
                scheme: z.enum(["ml-dsa-87", "rsa-4096"]),
                keyId: sha256Schema,
            }),
        ),
    }),
    asset: z.null(),
});

export type PauseManifest = z.infer<typeof PauseManifestSchema>;

export function buildReleaseManifest(input: BuildManifestInput): {
    bytes: Uint8Array;
    sha256: string;
    json: Manifest;
    signaturePolicy: Manifest["signaturePolicy"];
} {
    const signaturePolicy = {
        scope: "manifest" as const,
        required: input.keys.map((key) => (
            { scheme: key.scheme, keyId: key.keyId }
        )),
    };
    const manifest = {
        schemaVersion: 1 as const,
        deployment: {
            id: input.deploymentId,
            sequence: input.deploymentSequence,
            publicationSequence: input.publicationSequence,
            releaseId: input.releaseId,
            publishedAt: input.preparedAt.toISOString(),
        },
        target: {
            platform: input.target.platform,
            arch: input.target.arch,
            packageFormat: input.target.packageFormat,
            delivery: "direct" as const,
        },
        expiresAt: input.expiresAt.toISOString(),
        signaturePolicy,
        asset: {
            fileName: input.artifact.fileName,
            format: input.artifact.format,
            version: {
                channel: input.channelSlug,
                name: input.releaseVersion,
                code: input.releaseVersionCode,
            },
            releasedAt: input.releaseCreatedAt.toISOString(),
            downloads: input.downloads,
            patches: input.patches,
            sha256: input.artifact.sha256,
            size: input.artifact.size,
            changelog: input.changelog,
        },
    };

    const parsed = ManifestSchema.safeParse(manifest);
    if (!parsed.success) {
        throw new Error(
            `清单校验失败：${parsed.error.issues
                .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
                .join("; ")}`,
        );
    }

    const bytes = new TextEncoder().encode(JSON.stringify(parsed.data));
    return {
        bytes,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        json: parsed.data,
        signaturePolicy,
    };
}

export function buildPauseManifest(input: {
    deploymentId: string;
    deploymentSequence: number;
    publicationSequence: number;
    channelSlug: string;
    target: {
        platform: string;
        arch: string;
        packageFormat: string;
    };
    keys: ManifestSignatureKey[];
    expiresAt: Date;
    preparedAt: Date;
}): {
    bytes: Uint8Array;
    sha256: string;
    signaturePolicy: Manifest["signaturePolicy"];
} {
    const signaturePolicy = {
        scope: "manifest" as const,
        required: input.keys.map((key) => (
            { scheme: key.scheme, keyId: key.keyId }
        )),
    };
    const payload = {
        schemaVersion: 1,
        paused: true,
        deployment: {
            id: input.deploymentId,
            sequence: input.deploymentSequence,
            publicationSequence: input.publicationSequence,
            releaseId: null,
            publishedAt: input.preparedAt.toISOString(),
        },
        target: {
            platform: input.target.platform,
            arch: input.target.arch,
            packageFormat: input.target.packageFormat,
            delivery: "direct",
        },
        expiresAt: input.expiresAt.toISOString(),
        signaturePolicy,
        asset: null,
    };
    const parsed = PauseManifestSchema.safeParse(payload);
    if (!parsed.success) {
        throw new Error(
            `暂停清单校验失败：${parsed.error.issues
                .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
                .join("; ")}`,
        );
    }
    const bytes = new TextEncoder().encode(JSON.stringify(parsed.data));
    return {
        bytes,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        signaturePolicy,
    };
}
