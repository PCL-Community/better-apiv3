import { repoFormatValues } from "@/infrastructure/db/schema/enums";
import { sha256Schema } from "@/modules/releases/schemas";
import { z } from "@hono/zod-openapi";

export const RepoFormatSchema = z.enum(repoFormatValues).openapi("RepoFormat");
export const RepoArchSchema = z
    .enum(["amd64", "arm64", "x86_64", "aarch64"])
    .openapi("RepoArch");
export const RpmArchSchema = z.enum(["x86_64", "aarch64"]).openapi("RpmArch");
export const RepoPackageStateSchema = z
    .enum(["pending_upload", "verifying", "verified", "rejected", "retired"])
    .openapi("RepoPackageState");
export const RepoPublicationStateSchema = z
    .enum(["building", "awaiting_signature", "verified", "rejected", "superseded"])
    .openapi("RepoPublicationState");
export const RepoPublicationSourceSchema = z
    .enum(["release", "withdrawal", "renewal", "rebuild"])
    .openapi("RepoPublicationSource");

const packageNameSchema = z
    .string()
    .trim()
    .min(1)
    .max(128)
    .regex(/^[a-z0-9][a-z0-9+._-]{0,127}$/, "软件包名格式不合法");

const maxRepoPackageBytes = 2 * 1024 * 1024 * 1024;

export const ProjectRepoConfigSchema = z
    .object({
        id: z.uuid(),
        projectId: z.uuid(),
        format: RepoFormatSchema,
        enabled: z.boolean(),
        allowedPackageNames: z.array(z.string()),
        aptOrigin: z.string(),
        aptLabel: z.string(),
        aptComponent: z.string(),
        aptValidUntilDays: z.number().int(),
        rpmRequirePackageSig: z.boolean(),
        retentionDays: z.number().int(),
        maxVersionsPerChannel: z.number().int(),
        createdAt: z.iso.datetime(),
        updatedAt: z.iso.datetime(),
    })
    .openapi("ProjectRepoConfig");

export const ProjectRepoConfigListSchema = z
    .object({
        items: z.array(ProjectRepoConfigSchema),
    })
    .openapi("ProjectRepoConfigList");

export const UpsertRepoConfigSchema = z
    .object({
        enabled: z.boolean().default(true),
        allowedPackageNames: z.array(packageNameSchema).min(1).max(32),
        aptOrigin: z.string().trim().max(120).optional(),
        aptLabel: z.string().trim().max(120).optional(),
        aptComponent: z
            .string()
            .trim()
            .regex(/^[a-z0-9][a-z0-9-]{0,31}$/, "APT 组件名只能包含小写字母、数字和连字符")
            .optional(),
        aptValidUntilDays: z.number().int().min(1).max(90).optional(),
        rpmRequirePackageSig: z.boolean().optional(),
        retentionDays: z.number().int().min(1).max(365).optional(),
        maxVersionsPerChannel: z.number().int().min(1).max(50).optional(),
    })
    .openapi("UpsertRepoConfig");

export const RepoPackageSchema = z
    .object({
        id: z.uuid(),
        projectId: z.uuid(),
        releaseId: z.uuid(),
        targetId: z.uuid(),
        format: RepoFormatSchema,
        packageName: z.string().nullable(),
        packageVersion: z.string().nullable(),
        epoch: z.string().nullable(),
        releaseTag: z.string().nullable(),
        repoArch: RepoArchSchema,
        fileName: z.string(),
        sha256: z.string(),
        verifiedSha256: z.string().nullable(),
        size: z.number().int(),
        verifiedSize: z.number().int().nullable(),
        controlMetadata: z.record(z.string(), z.unknown()).nullable(),
        rpmSigFingerprints: z.array(z.string()),
        state: RepoPackageStateSchema,
        errorCode: z.string().nullable(),
        deleteAfterAt: z.iso.datetime().nullable(),
        verifiedAt: z.iso.datetime().nullable(),
        createdAt: z.iso.datetime(),
        updatedAt: z.iso.datetime(),
    })
    .openapi("RepoPackage");

export const RepoPackageListSchema = z
    .object({
        items: z.array(RepoPackageSchema),
    })
    .openapi("RepoPackageList");

export const CreateRepoPackageSchema = z
    .object({
        releaseId: z.uuid(),
        targetId: z.uuid(),
        fileName: z.string().trim().min(1).max(255),
        size: z.number().int().positive().max(maxRepoPackageBytes),
        sha256: sha256Schema,
    })
    .openapi("CreateRepoPackage");

export const ChannelRepoMembershipSchema = z
    .object({
        id: z.uuid(),
        channelId: z.uuid(),
        format: RepoFormatSchema,
        repoPackageId: z.uuid(),
        package: RepoPackageSchema,
        addedAt: z.iso.datetime(),
        removedAt: z.iso.datetime().nullable(),
    })
    .openapi("ChannelRepoMembership");

export const ChannelRepoMembershipListSchema = z
    .object({
        items: z.array(ChannelRepoMembershipSchema),
    })
    .openapi("ChannelRepoMembershipList");

export const AddChannelRepoPackageSchema = z
    .object({
        repoPackageId: z.uuid(),
    })
    .openapi("AddChannelRepoPackage");

export const TriggerRepoSnapshotSchema = z
    .object({
        format: RepoFormatSchema,
        repoArch: RpmArchSchema.optional(),
        source: z.enum(["rebuild", "renewal"]).default("rebuild"),
    })
    .superRefine((value, ctx) => {
        if (value.format === "apt" && value.repoArch !== undefined) {
            ctx.addIssue({
                code: "custom",
                path: ["repoArch"],
                message: "APT 快照为全架构共用，不支持指定 repoArch",
            });
        }
    })
    .openapi("TriggerRepoSnapshot");

export const RepoPublicationSchema = z
    .object({
        id: z.uuid(),
        channelId: z.uuid(),
        format: RepoFormatSchema,
        repoArch: RpmArchSchema.nullable(),
        publicationSequence: z.number().int(),
        source: RepoPublicationSourceSchema,
        state: RepoPublicationStateSchema,
        unsignedEntryKey: z.string().nullable(),
        unsignedEntrySha256: z.string().nullable(),
        signedEntryKey: z.string().nullable(),
        detachedSigKey: z.string().nullable(),
        signingKeyId: z.string().nullable(),
        validUntil: z.iso.datetime().nullable(),
        packageCount: z.number().int(),
        errorCode: z.string().nullable(),
        errorMessage: z.string().nullable(),
        deleteAfterAt: z.iso.datetime().nullable(),
        createdAt: z.iso.datetime(),
        verifiedAt: z.iso.datetime().nullable(),
        publishedAt: z.iso.datetime().nullable(),
    })
    .openapi("RepoPublication");

export const RepoPublicationListSchema = z
    .object({
        items: z.array(RepoPublicationSchema),
    })
    .openapi("RepoPublicationList");

export const SubmitRepoSignaturesSchema = z
    .object({
        inRelease: z.string().min(1).max(2_000_000).optional(),
        releaseGpg: z.string().min(1).max(512_000).optional(),
        ascSignature: z.string().min(1).max(512_000).optional(),
    })
    .refine(
        (value) =>
            (
                value.inRelease !== undefined && value.releaseGpg !== undefined
            ) ||
            value.ascSignature !== undefined,
        {
            message: "APT 需同时提供 inRelease 与 releaseGpg，RPM 需提供 ascSignature",
        },
    )
    .openapi("SubmitRepoSignatures");

export const ChannelRepoPointerSchema = z
    .object({
        channelId: z.uuid(),
        format: RepoFormatSchema,
        repoArchKey: z.string(),
        publicationId: z.uuid(),
        revision: z.number().int(),
        updatedAt: z.iso.datetime(),
        publication: RepoPublicationSchema,
    })
    .openapi("ChannelRepoPointer");

export const ChannelRepoPointerListSchema = z
    .object({
        items: z.array(ChannelRepoPointerSchema),
    })
    .openapi("ChannelRepoPointerList");

export const RepoConfigParamsSchema = z.object({
    orgId: z.uuid(),
    projectId: z.uuid(),
    format: RepoFormatSchema,
});

export const RepoPackageParamsSchema = z.object({
    orgId: z.uuid(),
    projectId: z.uuid(),
    repoPackageId: z.uuid(),
});

export const ChannelRepoParamsSchema = z.object({
    orgId: z.uuid(),
    projectId: z.uuid(),
    channelId: z.uuid(),
});

export const ChannelRepoPackageParamsSchema = ChannelRepoParamsSchema.extend({
    repoPackageId: z.uuid(),
});

export const RepoPublicationParamsSchema = z.object({
    orgId: z.uuid(),
    projectId: z.uuid(),
    publicationId: z.uuid(),
});

export type ProjectRepoConfigDto = z.infer<typeof ProjectRepoConfigSchema>;
export type RepoPackageDto = z.infer<typeof RepoPackageSchema>;
export type ChannelRepoMembershipDto = z.infer<typeof ChannelRepoMembershipSchema>;
export type RepoPublicationDto = z.infer<typeof RepoPublicationSchema>;
export type ChannelRepoPointerDto = z.infer<typeof ChannelRepoPointerSchema>;
