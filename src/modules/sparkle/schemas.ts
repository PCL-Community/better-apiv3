import { publicationKindValues, publicationStateValues } from "@/infrastructure/db/schema/enums";
import { z } from "@hono/zod-openapi";

const macosVersionSchema = z
    .string()
    .trim()
    .regex(/^\d+\.\d+(?:\.\d+)?$/, "macOS 版本号格式不合法（例如 13.0 或 14.2.1）");

const httpsBaseUrlSchema = z
    .string()
    .trim()
    .regex(/^https:\/\/[^/\s]+(?::\d+)?(?:\/[^?\s#]*)?$/, "必须为 HTTPS 地址");

export const SparkleNotesModeSchema = z
    .enum(["inline_markdown", "external_html"])
    .openapi("SparkleNotesMode");

export const SparkleInstallationTypeSchema = z
    .enum(["application", "package"])
    .openapi("SparkleInstallationType");

export const SparkleConfigSchema = z
    .object({
        projectId: z.uuid(),
        enabled: z.boolean(),
        bundleIdentifier: z.string(),
        feedTitle: z.string(),
        feedDescription: z.string(),
        defaultMinMacosVersion: z.string(),
        notesMode: SparkleNotesModeSchema,
        enclosureBaseUrl: z.string().nullable(),
        includeMirrorsExtension: z.boolean(),
        createdAt: z.iso.datetime(),
        updatedAt: z.iso.datetime(),
    })
    .openapi("SparkleConfig");

export const UpsertSparkleConfigSchema = z
    .object({
        enabled: z.boolean().default(true),
        bundleIdentifier: z
            .string()
            .trim()
            .min(3)
            .max(128)
            .regex(/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/, "Bundle Identifier 格式不合法"),
        feedTitle: z.string().trim().min(1).max(200),
        feedDescription: z.string().trim().max(2000).default(""),
        defaultMinMacosVersion: macosVersionSchema.default("13.0.0"),
        notesMode: SparkleNotesModeSchema.default("inline_markdown"),
        enclosureBaseUrl: httpsBaseUrlSchema.nullable().optional(),
        includeMirrorsExtension: z.boolean().default(true),
    })
    .openapi("UpsertSparkleConfig");

export const SparkleArtifactMetadataSchema = z
    .object({
        artifactId: z.uuid(),
        projectId: z.uuid(),
        sparkleVersion: z.string(),
        shortVersionString: z.string(),
        minMacosVersion: z.string().nullable(),
        maxMacosVersion: z.string().nullable(),
        installationType: SparkleInstallationTypeSchema,
        criticalUpdate: z.boolean(),
        phasedRolloutIntervalSeconds: z.number().int().nullable(),
        appleTeamId: z.string().nullable(),
        createdAt: z.iso.datetime(),
        updatedAt: z.iso.datetime(),
    })
    .openapi("SparkleArtifactMetadata");

export const UpsertSparkleArtifactMetadataSchema = z
    .object({
        sparkleVersion: z.string().trim().min(1).max(64),
        shortVersionString: z.string().trim().min(1).max(64),
        minMacosVersion: macosVersionSchema.nullable().optional(),
        maxMacosVersion: macosVersionSchema.nullable().optional(),
        installationType: SparkleInstallationTypeSchema.default("application"),
        criticalUpdate: z.boolean().default(false),
        phasedRolloutIntervalSeconds: z.number().int().positive().max(30 * 24
                                                                      * 3600).nullable().optional(),
        appleTeamId: z
            .string()
            .trim()
            .regex(/^[A-Z0-9]{10}$/, "Apple Team ID 必须是 10 位大写字母或数字")
            .nullable()
            .optional(),
    })
    .openapi("UpsertSparkleArtifactMetadata");

export const SparklePublicationSchema = z
    .object({
        id: z.uuid(),
        channelId: z.uuid(),
        targetId: z.uuid(),
        releaseId: z.uuid().nullable(),
        deploymentId: z.uuid().nullable(),
        kind: z.enum(publicationKindValues),
        deploymentSequence: z.number().int(),
        publicationSequence: z.number().int(),
        objectKey: z.string(),
        sha256: z.string(),
        signaturePolicy: z.record(z.string(), z.unknown()),
        expiresAt: z.iso.datetime(),
        state: z.enum(publicationStateValues),
        renewedFromId: z.uuid().nullable(),
        createdAt: z.iso.datetime(),
        verifiedAt: z.iso.datetime().nullable(),
        publishedAt: z.iso.datetime().nullable(),
    })
    .openapi("SparklePublication");

export const SparklePublicationListSchema = z
    .object({ items: z.array(SparklePublicationSchema) })
    .openapi("SparklePublicationList");

export const SparklePointerSchema = z
    .object({
        channelId: z.uuid(),
        targetId: z.uuid(),
        publicationId: z.uuid(),
        updatedAt: z.iso.datetime(),
        publication: SparklePublicationSchema,
    })
    .openapi("SparklePointer");

export const SparklePointerListSchema = z
    .object({ items: z.array(SparklePointerSchema) })
    .openapi("SparklePointerList");

export const PrepareSparkleSchema = z
    .object({
        channelId: z.uuid(),
        releaseId: z.uuid(),
        targetId: z.uuid().optional(),
    })
    .openapi("PrepareSparkle");

export const PrepareSparklePauseSchema = z
    .object({
        targetId: z.uuid().optional(),
    })
    .openapi("PrepareSparklePause");

export const SubmitSparkleSignaturesSchema = z
    .object({
        signatures: z
            .array(
                z.object({
                    scheme: z.enum(["ml-dsa-87", "rsa-4096"]),
                    keyId: z.string().regex(/^[0-9a-f]{64}$/),
                    signature: z.string().min(1).max(16_384),
                }),
            )
            .min(1)
            .max(4),
    })
    .openapi("SubmitSparkleSignatures");

export const SparklePublicationParamsSchema = z.object({
    orgId: z.uuid(),
    projectId: z.uuid(),
    publicationId: z.uuid(),
});

export const SparkleArtifactParamsSchema = z.object({
    orgId: z.uuid(),
    projectId: z.uuid(),
    artifactId: z.uuid(),
});

export const SparkleChannelParamsSchema = z.object({
    orgId: z.uuid(),
    projectId: z.uuid(),
    channelId: z.uuid(),
});

export type SparkleConfigDto = z.infer<typeof SparkleConfigSchema>;
export type SparkleArtifactMetadataDto = z.infer<typeof SparkleArtifactMetadataSchema>;
export type SparklePublicationDto = z.infer<typeof SparklePublicationSchema>;
export type SparklePointerDto = z.infer<typeof SparklePointerSchema>;
