import {
    deploymentKindValues,
    preparationKindValues,
    preparationStateValues,
    publicationKindValues,
    publicationSourceValues,
    publicationStateValues,
} from "@/infrastructure/db/schema/enums";
import { z } from "@hono/zod-openapi";

export const PreparationKindSchema = z.enum(preparationKindValues).openapi("PreparationKind");
export const PreparationStateSchema = z.enum(preparationStateValues).openapi("PreparationState");
export const PublicationKindSchema = z.enum(publicationKindValues).openapi("PublicationKind");
export const PublicationStateSchema = z.enum(publicationStateValues).openapi("PublicationState");
export const PublicationSourceSchema = z.enum(publicationSourceValues).openapi("PublicationSource");
export const DeploymentKindSchema = z.enum(deploymentKindValues).openapi("DeploymentKind");

export const PreparationSchema = z
    .object({
        id: z.uuid(),
        releaseId: z.uuid().nullable(),
        channelId: z.uuid(),
        kind: PreparationKindSchema,
        state: PreparationStateSchema,
        deploymentId: z.uuid(),
        deploymentSequence: z.number().int(),
        channelRevision: z.number().int(),
        targetCount: z.number().int(),
        readyCount: z.number().int(),
        errorCode: z.string().nullable(),
        errorMessage: z.string().nullable(),
        createdAt: z.iso.datetime(),
        updatedAt: z.iso.datetime(),
    })
    .openapi("Preparation");

export const PublicationSchema = z
    .object({
        id: z.uuid(),
        channelId: z.uuid(),
        targetId: z.uuid(),
        releaseId: z.uuid().nullable(),
        preparationId: z.uuid(),
        deploymentId: z.uuid().nullable(),
        kind: PublicationKindSchema,
        publicationSequence: z.number().int(),
        objectKey: z.string(),
        sha256: z.string(),
        signaturePolicy: z.record(z.string(), z.unknown()),
        expiresAt: z.iso.datetime(),
        state: PublicationStateSchema,
        source: PublicationSourceSchema,
        verifiedAt: z.iso.datetime().nullable(),
        publishedAt: z.iso.datetime().nullable(),
        createdAt: z.iso.datetime(),
    })
    .openapi("ManifestPublication");

export const PublicationListSchema = z
    .object({ items: z.array(PublicationSchema) })
    .openapi("ManifestPublicationList");

export const PreparationListSchema = z
    .object({ items: z.array(PreparationSchema) })
    .openapi("PreparationList");

export const SignatureSchema = z
    .object({
        scheme: z.enum(["ml-dsa-87", "rsa-4096"]),
        keyId: z.string().regex(/^[0-9a-f]{64}$/),
        signature: z.string().min(1).max(16_384),
    })
    .openapi("ManifestSignature");

export const SubmitSignaturesSchema = z
    .object({
        signatures: z.array(SignatureSchema).min(1).max(4),
    })
    .openapi("SubmitManifestSignatures");

export const DeploymentSchema = z
    .object({
        id: z.uuid(),
        channelId: z.uuid(),
        releaseId: z.uuid().nullable(),
        preparationId: z.uuid(),
        kind: DeploymentKindSchema,
        sequence: z.number().int(),
        createdAt: z.iso.datetime(),
    })
    .openapi("Deployment");

export const DeploymentListSchema = z
    .object({ items: z.array(DeploymentSchema) })
    .openapi("DeploymentList");

export const CreatePreparationSchema = z
    .object({ channelId: z.uuid() })
    .openapi("CreatePreparation");

export const CreateDeploymentSchema = z
    .object({ releaseId: z.uuid(), preparationId: z.uuid() })
    .openapi("CreateDeployment");

export const WithdrawDeploymentSchema = z
    .object({
        replacementDeploymentId: z.uuid().optional(),
        pausePreparationId: z.uuid().optional(),
        reason: z.string().trim().min(1).max(500),
    })
    .refine(
        (value) => Boolean(value.replacementDeploymentId !== undefined)
                   !== Boolean(value.pausePreparationId !== undefined),
        { message: "必须且只能提供 replacementDeploymentId 或 pausePreparationId" },
    )
    .openapi("WithdrawDeployment");

export const ReleaseNoteSchema = z
    .object({
        releaseId: z.uuid(),
        locale: z.string(),
        notesMarkdown: z.string(),
        updatedAt: z.iso.datetime(),
    })
    .openapi("ReleaseNote");

export const ReleaseNoteListSchema = z
    .object({ items: z.array(ReleaseNoteSchema) })
    .openapi("ReleaseNoteList");

export const UpsertReleaseNoteSchema = z
    .object({ notesMarkdown: z.string().max(200_000) })
    .openapi("UpsertReleaseNote");

export const PreparationParamsSchema = z.object({
    orgId: z.uuid(),
    projectId: z.uuid(),
    preparationId: z.uuid(),
});

export const PublicationParamsSchema = z.object({
    orgId: z.uuid(),
    projectId: z.uuid(),
    publicationId: z.uuid(),
});

export const DeploymentParamsSchema = z.object({
    orgId: z.uuid(),
    projectId: z.uuid(),
    deploymentId: z.uuid(),
});

export const ChannelDeploymentParamsSchema = z.object({
    orgId: z.uuid(),
    projectId: z.uuid(),
    channelId: z.uuid(),
});

export const ReleaseNoteParamsSchema = z.object({
    orgId: z.uuid(),
    projectId: z.uuid(),
    releaseId: z.uuid(),
    locale: z.string().min(2).max(16),
});

export const ManifestImportParamsSchema = z.object({
    orgId: z.uuid(),
    projectId: z.uuid(),
});

export const ManifestImportSchema = z
    .object({
        id: z.uuid(),
        sha256: z.string(),
        state: z.enum(["validated", "rejected"]),
        channelId: z.uuid().nullable(),
        targetId: z.uuid().nullable(),
        objectKey: z.string(),
        errors: z.array(z.object({ path: z.string(), message: z.string() })),
        createdAt: z.iso.datetime(),
    })
    .openapi("ManifestImport");

export const ManifestImportListSchema = z
    .object({ items: z.array(ManifestImportSchema) })
    .openapi("ManifestImportList");

export const CreateManifestImportSchema = z
    .object({
        channelId: z.uuid(),
        targetId: z.uuid(),
        manifest: z.record(z.string(), z.unknown()),
        raw: z.string().min(1).max(2 * 1024 * 1024).optional(),
    })
    .openapi("CreateManifestImport");

export type PreparationDto = z.infer<typeof PreparationSchema>;
export type PublicationDto = z.infer<typeof PublicationSchema>;
export type DeploymentDto = z.infer<typeof DeploymentSchema>;
export type ReleaseNoteDto = z.infer<typeof ReleaseNoteSchema>;
export type ManifestImportDto = z.infer<typeof ManifestImportSchema>;
