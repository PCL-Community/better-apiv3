import { signingKeyStateValues } from "@/infrastructure/db/schema/enums";
import { z } from "@hono/zod-openapi";

export const SigningSchemeSchema = z.enum(["ml-dsa-87", "rsa-4096"]).openapi("SigningScheme");
export const SigningKeyStateSchema = z
    .enum(signingKeyStateValues)
    .openapi("SigningKeyState");

export const SigningKeySchema = z
    .object({
        id: z.uuid(),
        scheme: SigningSchemeSchema,
        keyId: z.string(),
        fingerprint: z.string(),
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

export const CreateSigningKeySchema = z
    .object({
        scheme: SigningSchemeSchema,
        publicKey: z.string().trim().min(1).max(16_384),
    })
    .openapi("CreateSigningKey");

export const UpdateSigningKeySchema = z
    .object({
        state: z.enum(["active", "retired", "revoked"]),
    })
    .openapi("UpdateSigningKey");

export const SigningKeyParamsSchema = z.object({
    orgId: z.uuid(),
    projectId: z.uuid(),
    keyId: z.string().regex(/^[0-9a-f]{64}$/),
});

export type SigningKeyDto = z.infer<typeof SigningKeySchema>;
