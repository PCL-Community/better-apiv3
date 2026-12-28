import { announcementStateValues, platformValues } from "@/infrastructure/db/schema/enums";
import { packageFormatPattern, slugPattern } from "@/modules/projects/identifiers";
import { z } from "@hono/zod-openapi";

const slugSchema = z
    .string()
    .trim()
    .min(1)
    .max(63)
    .regex(slugPattern, "必须是小写字母、数字或连字符");

const packageSchema = z
    .string()
    .trim()
    .min(1)
    .max(32)
    .regex(packageFormatPattern, "必须是小写字母、数字或连字符");

export const AnnouncementStateSchema = z.enum(announcementStateValues).openapi("AnnouncementState");

export const AnnouncementActionSchema = z
    .object({
        label: z.string().trim().min(1).max(40),
        url: z
            .url()
            .refine((value) => value.startsWith("https://"), { message: "只允许 HTTPS 链接" }),
    })
    .openapi("AnnouncementAction");

export const AnnouncementTranslationSchema = z
    .object({
        locale: z.string(),
        title: z.string(),
        bodyMarkdown: z.string(),
        actions: z.array(AnnouncementActionSchema),
        sourceVersion: z.number().int(),
        reviewedAt: z.iso.datetime().nullable(),
        stale: z.boolean(),
        createdAt: z.iso.datetime(),
        updatedAt: z.iso.datetime(),
    })
    .openapi("AnnouncementTranslation");

export const AnnouncementTranslationSummarySchema = z
    .object({
        locale: z.string(),
        title: z.string(),
        sourceVersion: z.number().int(),
        reviewedAt: z.iso.datetime().nullable(),
        stale: z.boolean(),
    })
    .openapi("AnnouncementTranslationSummary");

export const AnnouncementSchema = z
    .object({
        id: z.uuid(),
        organizationId: z.uuid(),
        projectId: z.uuid(),
        state: AnnouncementStateSchema,
        startsAt: z.iso.datetime().nullable(),
        endsAt: z.iso.datetime().nullable(),
        publishedAt: z.iso.datetime().nullable(),
        pinned: z.boolean(),
        scopeChannels: z.array(z.string()),
        scopePlatforms: z.array(z.string()),
        scopePackages: z.array(z.string()),
        sourceVersion: z.number().int(),
        rowVersion: z.number().int(),
        translations: z.array(AnnouncementTranslationSummarySchema),
        createdAt: z.iso.datetime(),
        updatedAt: z.iso.datetime(),
    })
    .openapi("Announcement");

export const AnnouncementDetailSchema = AnnouncementSchema.extend({
    translations: z.array(AnnouncementTranslationSchema),
}).openapi("AnnouncementDetail");

export const AnnouncementListSchema = z
    .object({
        items: z.array(AnnouncementSchema),
        nextCursor: z.string().nullable(),
    })
    .openapi("AnnouncementList");

const announcementScopesSchema = {
    scopeChannels: z.array(slugSchema).max(20).optional(),
    scopePlatforms: z.array(z.enum(platformValues)).max(3).optional(),
    scopePackages: z.array(packageSchema).max(20).optional(),
};

export const CreateAnnouncementSchema = z
    .object({
        pinned: z.boolean().optional(),
        startsAt: z.iso.datetime().nullable().optional(),
        endsAt: z.iso.datetime().nullable().optional(),
        ...announcementScopesSchema,
    })
    .superRefine((value, ctx) => {
        if (value.startsAt && value.endsAt && new Date(value.endsAt) <= new Date(value.startsAt)) {
            ctx.addIssue({
                code: "custom",
                path: ["endsAt"],
                message: "结束时间必须晚于开始时间",
            });
        }
    })
    .openapi("CreateAnnouncement");

export const UpsertTranslationSchema = z
    .object({
        title: z.string().trim().min(1).max(120),
        bodyMarkdown: z.string().trim().min(1).max(20_000),
        actions: z.array(AnnouncementActionSchema).max(3).optional(),
        reviewed: z.boolean().optional(),
    })
    .openapi("UpsertAnnouncementTranslation");

export const UpdateAnnouncementSchema = z
    .object({
        rowVersion: z.number().int().positive(),
        translation: UpsertTranslationSchema.extend({
            locale: z.string().trim().min(2).max(35),
        }).optional(),
        pinned: z.boolean().optional(),
        startsAt: z.iso.datetime().nullable().optional(),
        endsAt: z.iso.datetime().nullable().optional(),
        ...announcementScopesSchema,
    })
    .superRefine((value, ctx) => {
        if (value.startsAt && value.endsAt && new Date(value.endsAt) <= new Date(value.startsAt)) {
            ctx.addIssue({
                code: "custom",
                path: ["endsAt"],
                message: "结束时间必须晚于开始时间",
            });
        }
    })
    .openapi("UpdateAnnouncement");

export const PublishAnnouncementSchema = z
    .object({
        rowVersion: z.number().int().positive(),
    })
    .openapi("PublishAnnouncement");

export const ArchiveAnnouncementSchema = z
    .object({
        rowVersion: z.number().int().positive(),
    })
    .openapi("ArchiveAnnouncement");

export const PreviewMarkdownSchema = z
    .object({
        bodyMarkdown: z.string().max(20_000),
    })
    .openapi("PreviewMarkdown");

export const PreviewMarkdownResultSchema = z
    .object({
        html: z.string(),
    })
    .openapi("PreviewMarkdownResult");

export const PublicAnnouncementSchema = z
    .object({
        id: z.uuid(),
        title: z.string(),
        bodyMarkdown: z.string(),
        actions: z.array(AnnouncementActionSchema),
        locale: z.string(),
        fallbackUsed: z.boolean(),
        availableLocales: z.array(z.string()),
        publishedAt: z.iso.datetime(),
        pinned: z.boolean(),
    })
    .openapi("PublicAnnouncement");

export const PublicAnnouncementListSchema = z
    .object({
        items: z.array(PublicAnnouncementSchema),
        nextCursor: z.string().nullable(),
        requestedLocale: z.string(),
    })
    .openapi("PublicAnnouncementList");

export const PublicAnnouncementDetailSchema = PublicAnnouncementSchema.extend({
    requestedLocale: z.string(),
}).openapi("PublicAnnouncementDetail");

export const PublicAnnouncementQuerySchema = z.object({
    locale: z.string().trim().max(35).optional(),
    channel: slugSchema.optional(),
    platform: z.enum(platformValues).optional(),
    package: packageSchema.optional(),
    cursor: z.string().max(512).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const AnnouncementParamsSchema = z.object({
    orgId: z.uuid(),
    projectId: z.uuid(),
    announcementId: z.uuid(),
});

export const TranslationParamsSchema = AnnouncementParamsSchema.extend({
    locale: z.string().trim().min(2).max(35),
});

export const PublicAnnouncementParamsSchema = z.object({
    org: z.string().min(1).max(63),
    project: z.string().min(1).max(63),
});

export const PublicAnnouncementDetailParamsSchema = PublicAnnouncementParamsSchema.extend({
    announcementId: z.uuid(),
});

export type AnnouncementAction = z.infer<typeof AnnouncementActionSchema>;
export type AnnouncementDto = z.infer<typeof AnnouncementSchema>;
export type AnnouncementDetailDto = z.infer<typeof AnnouncementDetailSchema>;
export type AnnouncementTranslationDto = z.infer<typeof AnnouncementTranslationSchema>;
export type PublicAnnouncementDto = z.infer<typeof PublicAnnouncementSchema>;
export type CreateAnnouncementInput = z.infer<typeof CreateAnnouncementSchema>;
export type UpdateAnnouncementInput = z.infer<typeof UpdateAnnouncementSchema>;
export type UpsertTranslationInput = z.infer<typeof UpsertTranslationSchema>;
