import { mirrorKindValues } from "@/infrastructure/db/schema/enums";
import { z } from "@hono/zod-openapi";

const groupNameSchema = z
    .string()
    .trim()
    .min(1)
    .max(32)
    .regex(/^[a-z0-9][a-z0-9-]{0,31}$/, "必须是小写字母、数字或连字符");

export const httpsUrlSchema = z
    .url()
    .refine((value) => value.startsWith("https://"), { message: "必须是 HTTPS 地址" });

export const MirrorKindSchema = z.enum(mirrorKindValues).openapi("MirrorKind");

export const StorageMirrorSchema = z
    .object({
        id: z.uuid(),
        organizationId: z.uuid(),
        projectId: z.uuid(),
        name: z.string(),
        kind: MirrorKindSchema,
        endpoint: z.string().nullable(),
        hasCredentials: z.boolean(),
        syncStatus: z.enum([
            "idle",
            "pending",
            "syncing",
            "ready",
            "cancelled",
            "retrying",
            "failed",
        ]).optional(),
        publicBaseUrl: z.string(),
        groupName: z.string(),
        priority: z.number().int(),
        required: z.boolean(),
        enabled: z.boolean(),
        createdAt: z.iso.datetime(),
        updatedAt: z.iso.datetime(),
    })
    .openapi("StorageMirror");

export const StorageMirrorListSchema = z
    .object({
        items: z.array(StorageMirrorSchema),
    })
    .openapi("StorageMirrorList");

export const CreateStorageMirrorSchema = z
    .object({
        name: z.string().trim().min(1).max(80),
        kind: MirrorKindSchema,
        endpoint: z.string().trim().min(1).max(500).nullable().optional(),
        publicBaseUrl: httpsUrlSchema,
        groupName: groupNameSchema,
        priority: z.number().int().min(0).max(10000).optional(),
        required: z.boolean().optional(),
        enabled: z.boolean().optional(),
    })
    .superRefine((value, ctx) => {
        if (value.kind === "ftp") {
            if (!value.endpoint) {
                ctx.addIssue({
                    code: "custom",
                    path: ["endpoint"],
                    message: "FTP 镜像必须提供 endpoint",
                });
                return;
            }
            if (!value.endpoint.startsWith("ftps://") && !value.endpoint.startsWith("sftp://")) {
                ctx.addIssue({
                    code: "custom",
                    path: ["endpoint"],
                    message: "只允许 ftps:// 或 sftp://",
                });
            }
        }
    })
    .openapi("CreateStorageMirror");

export const UpdateStorageMirrorSchema = z
    .object({
        name: z.string().trim().min(1).max(80).optional(),
        endpoint: z.string().trim().min(1).max(500).nullable().optional(),
        publicBaseUrl: httpsUrlSchema.optional(),
        groupName: groupNameSchema.optional(),
        priority: z.number().int().min(0).max(10000).optional(),
        required: z.boolean().optional(),
        enabled: z.boolean().optional(),
    })
    .refine(
        (value) =>
            value.name !== undefined ||
            value.endpoint !== undefined ||
            value.publicBaseUrl !== undefined ||
            value.groupName !== undefined ||
            value.priority !== undefined ||
            value.required !== undefined ||
            value.enabled !== undefined,
        { message: "至少提供一个要修改的字段" },
    )
    .openapi("UpdateStorageMirror");

export const MirrorParamsSchema = z.object({
    orgId: z.uuid(),
    projectId: z.uuid(),
    mirrorId: z.uuid(),
});

export const ProjectParamsSchema = z.object({
    orgId: z.uuid(),
    projectId: z.uuid(),
});

export type StorageMirrorDto = z.infer<typeof StorageMirrorSchema>;
export type CreateStorageMirrorInput = z.infer<typeof CreateStorageMirrorSchema>;
export type UpdateStorageMirrorInput = z.infer<typeof UpdateStorageMirrorSchema>;
