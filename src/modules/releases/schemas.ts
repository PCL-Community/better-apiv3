import {
    artifactFormatValues,
    mirrorStateValues,
    releaseStateValues,
} from "@/infrastructure/db/schema/enums";
import { TargetSchema } from "@/modules/projects/schemas";
import { z } from "@hono/zod-openapi";

export const ReleaseStateSchema = z.enum(releaseStateValues).openapi("ReleaseState");
export const ArtifactFormatSchema = z.enum(artifactFormatValues).openapi("ArtifactFormat");
export const ReleaseSchema = z
    .object({
        id: z.uuid(),
        organizationId: z.uuid(),
        projectId: z.uuid(),
        version: z.string(),
        versionCode: z.number().int(),
        notes: z.string(),
        state: ReleaseStateSchema,
        rowVersion: z.number().int(),
        artifactCount: z.number().int(),
        createdAt: z.iso.datetime(),
        updatedAt: z.iso.datetime(),
    })
    .openapi("Release");

export const ReleaseDetailSchema = ReleaseSchema.extend({
    artifacts: z.array(
        z.object({
            id: z.uuid(),
            releaseId: z.uuid(),
            targetId: z.uuid(),
            target: TargetSchema,
            fileName: z.string(),
            size: z.number().int(),
            sha256: z.string(),
            format: ArtifactFormatSchema,
            verifiedAt: z.iso.datetime(),
            createdAt: z.iso.datetime(),
            updatedAt: z.iso.datetime(),
        }),
    ),
}).openapi("ReleaseDetail");

export const ArtifactMirrorStateSchema = z
    .object({
        mirrorId: z.uuid(),
        name: z.string(),
        kind: z.enum(["ftp", "http"]),
        required: z.boolean(),
        state: z.enum(mirrorStateValues),
        verifiedAt: z.iso.datetime().nullable(),
        errorCode: z.string().nullable(),
    })
    .openapi("ArtifactMirrorState");

export const ArtifactMirrorStateListSchema = z
    .object({
        items: z.array(ArtifactMirrorStateSchema),
    })
    .openapi("ArtifactMirrorStateList");

export const ReleaseListSchema = z
    .object({
        items: z.array(ReleaseSchema),
        nextCursor: z.string().nullable(),
    })
    .openapi("ReleaseList");

export const ReleaseParamsSchema = z.object({
    orgId: z.uuid(),
    projectId: z.uuid(),
    releaseId: z.uuid(),
});

export const ArtifactParamsSchema = ReleaseParamsSchema.extend({
    artifactId: z.uuid(),
});

export const ArtifactMirrorParamsSchema = ArtifactParamsSchema.extend({
    mirrorId: z.uuid(),
});

export type ReleaseDto = z.infer<typeof ReleaseSchema>;
export type ReleaseDetailDto = z.infer<typeof ReleaseDetailSchema>;
export type ArtifactMirrorStateDto = z.infer<typeof ArtifactMirrorStateSchema>;
