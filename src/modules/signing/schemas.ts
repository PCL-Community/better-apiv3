import {
    signatureSchemeValues,
    signingKeyStateValues,
    signingKeyUsageValues,
} from "@/infrastructure/db/schema/enums";
import { z } from "@hono/zod-openapi";

export const SigningKeyUsageSchema = z
    .enum(signingKeyUsageValues)
    .openapi("SigningKeyUsage");

export const SigningSchemeSchema = z
    .enum(signatureSchemeValues)
    .openapi("SigningScheme");

export const SigningKeyStateSchema = z
    .enum(signingKeyStateValues)
    .openapi("SigningKeyState");

export const SigningKeySchema = z
    .object({
        id: z.uuid(),
        usage: SigningKeyUsageSchema,
        scheme: SigningSchemeSchema,
        keyId: z.string(),
        fingerprint: z.string(),
        publicKeyArmor: z.string().nullable(),
        dependentPackages: z.array(z.string()).optional(),
        state: SigningKeyStateSchema,
        validFrom: z.iso.datetime(),
        validTo: z.iso.datetime().nullable(),
        revokedAt: z.iso.datetime().nullable(),
        createdAt: z.iso.datetime(),
    })
    .openapi("SigningKey");

export const SigningKeyListSchema = z
    .object({ items: z.array(SigningKeySchema) })
    .openapi("SigningKeyList");

export const SigningKeyListQuerySchema = z.object({
    usage: SigningKeyUsageSchema.optional(),
});

export const CreateSigningKeySchema = z
    .object({
        usage: SigningKeyUsageSchema,
        scheme: SigningSchemeSchema,
        publicKey: z.string().trim().min(1).max(65_536),
    })
    .superRefine((value, ctx) => {
        const sparkle = value.usage === "sparkle_feed";
        const sparkleScheme = value.scheme === "ml-dsa-87" || value.scheme === "rsa-4096";
        if (sparkle !== sparkleScheme) {
            ctx.addIssue({
                code: "custom",
                path: ["scheme"],
                message: sparkle
                    ? "Sparkle 仅支持 ml-dsa-87 或 rsa-4096"
                    : "软件源和软件包仅支持 openpgp-rsa4096 或 openpgp-pqc-mldsa87",
            });
        }
    })
    .openapi("CreateSigningKey");

export const UpdateSigningKeySchema = z
    .object({
        state: z.enum(["active", "retired", "revoked"]),
        usage: SigningKeyUsageSchema.optional(),
    })
    .openapi("UpdateSigningKey");

export const SigningKeyParamsSchema = z.object({
    orgId: z.uuid(),
    projectId: z.uuid(),
    keyId: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
});

export type SigningKeyDto = z.infer<typeof SigningKeySchema>;
