import {
    artifactFormatValues,
    artifactStateValues,
    releaseStateValues,
    uploadPurposeValues,
    uploadSessionStateValues,
} from "@/infrastructure/db/schema/enums";
import { TargetSchema } from "@/modules/projects/schemas";
import { z } from "@hono/zod-openapi";

export const sha256Schema = z
    .string()
    .trim()
    .regex(/^[0-9a-f]{64}$/, "必须是 64 位小写十六进制 SHA-256");

const maxArtifactBytes = 2 * 1024 * 1024 * 1024;
const maxPatchBytes = 256 * 1024 * 1024;

export const ReleaseStateSchema = z.enum(releaseStateValues).openapi("ReleaseState");
export const ArtifactFormatSchema = z.enum(artifactFormatValues).openapi("ArtifactFormat");
export const ArtifactStateSchema = z.enum(artifactStateValues).openapi("ArtifactState");
export const UploadPurposeSchema = z.enum(uploadPurposeValues).openapi("UploadPurpose");
export const UploadSessionStateSchema = z
    .enum(uploadSessionStateValues)
    .openapi("UploadSessionState");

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
        verifiedArtifactCount: z.number().int(),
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
            verifiedSha256: z.string().nullable(),
            format: ArtifactFormatSchema,
            state: ArtifactStateSchema,
            errorCode: z.string().nullable(),
            verifiedAt: z.iso.datetime().nullable(),
            createdAt: z.iso.datetime(),
            updatedAt: z.iso.datetime(),
        }),
    ),
    patches: z.array(
        z.object({
            id: z.uuid(),
            baseArtifactId: z.uuid(),
            targetArtifactId: z.uuid(),
            fileName: z.string(),
            size: z.number().int(),
            sha256: z.string(),
            verifiedSha256: z.string().nullable(),
            state: ArtifactStateSchema,
            errorCode: z.string().nullable(),
            verifiedAt: z.iso.datetime().nullable(),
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
        state: z.enum(["pending", "syncing", "ready", "failed"]),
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

export const CreateReleaseSchema = z
    .object({
        version: z
            .string()
            .trim()
            .min(1)
            .max(64)
            .regex(/^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$/, "版本号格式不合法"),
        versionCode: z.number().int().positive().max(2147483647),
        notes: z.string().max(200_000).optional(),
    })
    .openapi("CreateRelease");

export const UpdateReleaseSchema = z
    .object({
        version: z
            .string()
            .trim()
            .min(1)
            .max(64)
            .regex(/^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$/, "版本号格式不合法")
            .optional(),
        versionCode: z.number().int().positive().max(2147483647).optional(),
        notes: z.string().max(200_000).optional(),
        rowVersion: z.number().int().positive(),
    })
    .refine(
        (value) =>
            value.version !== undefined ||
            value.versionCode !== undefined ||
            value.notes !== undefined,
        { message: "至少提供一个要修改的字段" },
    )
    .openapi("UpdateRelease");

export const CreateArtifactSchema = z
    .object({
        targetId: z.uuid(),
        fileName: z.string().trim().min(1).max(255),
        size: z.number().int().positive().max(maxArtifactBytes),
        sha256: sha256Schema,
        format: ArtifactFormatSchema,
    })
    .openapi("CreateArtifact");

export const CreatePatchSchema = z
    .object({
        baseArtifactId: z.uuid(),
        targetArtifactId: z.uuid(),
        fileName: z
            .string()
            .trim()
            .regex(/^[0-9a-f]{64}_[0-9a-f]{64}\.patch$/, "补丁文件名不合法"),
        size: z.number().int().positive().max(maxPatchBytes),
        sha256: sha256Schema,
    })
    .openapi("CreateDeltaPatch");

export const UploadSessionSchema = z
    .object({
        id: z.uuid(),
        purpose: UploadPurposeSchema,
        state: UploadSessionStateSchema,
        fileName: z.string(),
        size: z.number().int(),
        sha256: z.string(),
        partSize: z.number().int(),
        partCount: z.number().int(),
        expiresAt: z.iso.datetime(),
        createdAt: z.iso.datetime(),
    })
    .openapi("UploadSession");

export const CreateUploadSessionSchema = z
    .object({
        purpose: UploadPurposeSchema,
        artifactId: z.uuid().optional(),
        patchId: z.uuid().optional(),
        repoPackageId: z.uuid().optional(),
    })
    .superRefine((value, ctx) => {
        if (value.purpose === "artifact" && !value.artifactId) {
            ctx.addIssue({ code: "custom", path: ["artifactId"], message: "缺少 artifactId" });
        }
        if (value.purpose === "patch" && !value.patchId) {
            ctx.addIssue({ code: "custom", path: ["patchId"], message: "缺少 patchId" });
        }
        if (value.purpose === "repo_package" && !value.repoPackageId) {
            ctx.addIssue({
                code: "custom",
                path: ["repoPackageId"],
                message: "缺少 repoPackageId",
            });
        }
    })
    .openapi("CreateUploadSession");

export const UploadPartSchema = z.object({
    partNumber: z.number().int().min(1).max(64),
    etag: z.string().min(1).max(200),
});

export const CompleteUploadSchema = z
    .object({
        parts: z.array(UploadPartSchema).min(1).max(64).optional(),
    })
    .openapi("CompleteUpload");

export const PartUrlsSchema = z
    .object({
        partNumbers: z.array(z.number().int().min(1).max(64)).min(1).max(64),
    })
    .openapi("UploadPartUrls");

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

export const PatchParamsSchema = ReleaseParamsSchema.extend({
    patchId: z.uuid(),
});

export const UploadSessionParamsSchema = z.object({
    orgId: z.uuid(),
    projectId: z.uuid(),
    sessionId: z.uuid(),
});

export type ReleaseDto = z.infer<typeof ReleaseSchema>;
export type ReleaseDetailDto = z.infer<typeof ReleaseDetailSchema>;
export type CreateReleaseInput = z.infer<typeof CreateReleaseSchema>;
export type UpdateReleaseInput = z.infer<typeof UpdateReleaseSchema>;
export type CreateArtifactInput = z.infer<typeof CreateArtifactSchema>;
export type CreatePatchInput = z.infer<typeof CreatePatchSchema>;
export type UploadSessionDto = z.infer<typeof UploadSessionSchema>;
export type ArtifactMirrorStateDto = z.infer<typeof ArtifactMirrorStateSchema>;
