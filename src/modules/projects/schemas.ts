import { archValues, deliveryValues, platformValues } from "@/infrastructure/db/schema/enums";
import { LocaleSchema } from "@/infrastructure/i18n/schemas";
import { z } from "@hono/zod-openapi";

import { isRepoPackage, supportsPackageRepo } from "./packages";

const slugSchema = z
    .string()
    .trim()
    .min(1)
    .max(63)
    .regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/, "必须是小写字母、数字或连字符");

const packageSchema = z
    .string()
    .trim()
    .min(1)
    .max(32)
    .regex(/^[a-z0-9][a-z0-9-]{0,31}$/, "必须是小写字母、数字或连字符");

export const PlatformSchema = z.enum(platformValues).openapi("Platform");
export const ArchSchema = z.enum(archValues).openapi("Arch");
export const DeliverySchema = z.enum(deliveryValues).openapi("Delivery");

export const ProjectSchema = z
    .object({
        id: z.uuid(),
        organizationId: z.uuid(),
        slug: z.string(),
        name: z.string(),
        visibility: z.literal("public"),
        defaultLocale: z.string(),
        supportedLocales: z.array(z.string()),
        features: z.record(z.string(), z.unknown()),
        createdAt: z.iso.datetime(),
        updatedAt: z.iso.datetime(),
    })
    .openapi("Project");

export const ProjectListSchema = z
    .object({
        items: z.array(ProjectSchema),
        nextCursor: z.string().nullable(),
    })
    .openapi("ProjectList");

export const TargetSchema = z
    .object({
        id: z.uuid(),
        organizationId: z.uuid(),
        projectId: z.uuid(),
        platform: PlatformSchema,
        arch: ArchSchema,
        packageFormat: z.string(),
        delivery: DeliverySchema,
        patchSupported: z.boolean(),
        label: z.string().nullable(),
        createdAt: z.iso.datetime(),
    })
    .openapi("ProjectTarget");

export const TargetListSchema = z
    .object({
        items: z.array(TargetSchema),
    })
    .openapi("ProjectTargetList");

export const ChannelSchema = z
    .object({
        id: z.uuid(),
        organizationId: z.uuid(),
        projectId: z.uuid(),
        slug: z.string(),
        name: z.string(),
        currentDeploymentId: z.uuid().nullable(),
        revision: z.number().int(),
        signaturePolicy: z.string(),
        createdAt: z.iso.datetime(),
        updatedAt: z.iso.datetime(),
    })
    .openapi("Channel");

export const ChannelListSchema = z
    .object({
        items: z.array(ChannelSchema),
    })
    .openapi("ChannelList");

const ChannelInputSchema = z.object({
    slug: slugSchema,
    name: z.string().trim().min(1).max(50),
});

export const CreateProjectSchema = z
    .object({
        slug: slugSchema,
        name: z.string().trim().min(1).max(100),
        defaultLocale: LocaleSchema.optional(),
        supportedLocales: z.array(LocaleSchema).min(1).max(7).optional(),
        channels: z.array(ChannelInputSchema).min(1).max(10).optional(),
        features: z.record(z.string(), z.unknown()).optional(),
    })
    .superRefine((value, ctx) => {
        if (
            value.defaultLocale &&
            value.supportedLocales &&
            !value.supportedLocales.includes(value.defaultLocale)
        ) {
            ctx.addIssue({
                code: "custom",
                path: ["defaultLocale"],
                message: "默认语言必须在支持的语言中",
            });
        }
    })
    .openapi("CreateProject");

export const UpdateProjectSchema = z
    .object({
        name: z.string().trim().min(1).max(100).optional(),
        defaultLocale: LocaleSchema.optional(),
        supportedLocales: z.array(LocaleSchema).min(1).max(7).optional(),
        features: z.record(z.string(), z.unknown()).optional(),
    })
    .refine(
        (value) =>
            value.name !== undefined ||
            value.defaultLocale !== undefined ||
            value.supportedLocales !== undefined ||
            value.features !== undefined,
        { message: "至少提供一个要修改的字段" },
    )
    .openapi("UpdateProject");

export const CreateTargetSchema = z
    .object({
        platform: PlatformSchema,
        arch: ArchSchema,
        packageFormat: packageSchema,
        delivery: DeliverySchema.optional(),
        patchSupported: z.boolean().optional(),
        label: z.string().trim().min(1).max(80).optional(),
    })
    .superRefine((value, ctx) => {
        const delivery = value.delivery ?? "direct";
        const repo = isRepoPackage(value.packageFormat);
        if (repo && !supportsPackageRepo(value.platform, value.arch)) {
            ctx.addIssue({
                code: "custom",
                path: [
                    value.platform === "linux"
                        ? "arch"
                        : "platform",
                ],
                message: "deb 和 rpm 仅支持 Linux x64 或 ARM64",
            });
        }
        if (repo && delivery !== "package_repo") {
            ctx.addIssue({
                code: "custom",
                path: ["delivery"],
                message: "deb/rpm 目标必须使用 package_repo",
            });
        }
        if (!repo && delivery === "package_repo") {
            ctx.addIssue({
                code: "custom",
                path: ["delivery"],
                message: "只有 deb/rpm 目标可以使用 package_repo",
            });
        }
    })
    .openapi("CreateProjectTarget");

export const UpdateTargetSchema = z
    .object({
        label: z.string().trim().min(1).max(80).nullable().optional(),
    })
    .refine((value) => value.label !== undefined, { message: "至少提供一个要修改的字段" })
    .openapi("UpdateProjectTarget");

export const CreateChannelSchema = z
    .object({
        slug: slugSchema,
        name: z.string().trim().min(1).max(50),
        signaturePolicy: z.enum(["manifest"]).optional(),
    })
    .openapi("CreateChannel");

export const UpdateChannelSchema = z
    .object({
        name: z.string().trim().min(1).max(50).optional(),
        signaturePolicy: z.enum(["manifest"]).optional(),
    })
    .refine(
        (value) => value.name !== undefined || value.signaturePolicy !== undefined,
        { message: "至少提供一个要修改的字段" },
    )
    .openapi("UpdateChannel");

export const ProjectParamsSchema = z.object({
    orgId: z.uuid(),
    projectId: z.uuid(),
});

export const TargetParamsSchema = ProjectParamsSchema.extend({
    targetId: z.uuid(),
});

export const ChannelParamsSchema = ProjectParamsSchema.extend({
    channelId: z.uuid(),
});

export const OrganizationParamsSchema = z.object({
    orgId: z.uuid(),
});

export type ProjectDto = z.infer<typeof ProjectSchema>;
export type TargetDto = z.infer<typeof TargetSchema>;
export type ChannelDto = z.infer<typeof ChannelSchema>;
export type CreateProjectInput = z.infer<typeof CreateProjectSchema>;
export type UpdateProjectInput = z.infer<typeof UpdateProjectSchema>;
export type CreateTargetInput = z.infer<typeof CreateTargetSchema>;
export type UpdateTargetInput = z.infer<typeof UpdateTargetSchema>;
export type CreateChannelInput = z.infer<typeof CreateChannelSchema>;
export type UpdateChannelInput = z.infer<typeof UpdateChannelSchema>;
