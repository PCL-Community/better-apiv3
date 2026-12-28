import { ApiError } from "@/infrastructure/http/errors";
import { parseSigningPublicKey } from "@/infrastructure/signing/manifest";
import { constants, createHash, createPublicKey, verify } from "node:crypto";
import { z } from "zod";

export const headType = "application/vnd.apiv3.channel-head.v1+json";

export function scheduledVersion(
    source: { base: string; code: number },
    suffix: string,
    commit: string,
) {
    return {
        version: `${source.base}-${suffix}.${commit.slice(0, 12)}`,
        versionCode: source.code,
    };
}

export const sha256 = (bytes: string | Uint8Array) =>
    createHash("sha256").update(bytes).digest("hex");
export const digest = z.string().regex(/^[0-9a-f]{64}$/);
export const workflow = z
    .string()
    .regex(/^[\w-]+\.ya?ml$/)
    .max(128);
const base64 = z.base64().max(8192);
const identifier = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/);
export const jsonPointer = z
    .string()
    .max(128)
    .startsWith("/")
    .refine((v) => !/~(?![01])/.test(v));
export const repositoryPath = z
    .string()
    .max(256)
    .regex(/^[a-zA-Z0-9._/-]+$/)
    .refine((v) => v.split("/").every((part) => part && part !== "." && part !== ".."));
const approver = z
    .base64()
    .max(256)
    .refine((value) => {
        try {
            const key = createPublicKey({
                key: Buffer.from(value, "base64"),
                type: "spki",
                format: "der",
            });
            return (
                key.asymmetricKeyType === "ec"
                && key.asymmetricKeyDetails?.namedCurve === "prime256v1"
                && key.export({ type: "spki", format: "der" }).toString("base64") === value
            );
        } catch {
            return false;
        }
    }, "授权设备需要 P-256 公钥");
export const publicKey = z
    .strictObject({
        keyid: digest,
        algorithm: z.enum(["ml-dsa-87", "rsa-4096-pss-sha512"]),
        spkiBase64: base64,
    })
    .refine((key) => {
        try {
            const parsed = parseSigningPublicKey(
                key.spkiBase64,
                key.algorithm === "ml-dsa-87" ? "ml-dsa-87" : "rsa-4096",
            );
            return parsed.keyId === key.keyid && parsed.derBase64 === key.spkiBase64;
        } catch {
            return false;
        }
    }, "公钥算法或指纹不匹配");

export const targetSchema = z.strictObject({
    platform: identifier,
    arch: identifier,
    packageFormat: identifier,
});
type Target = z.infer<typeof targetSchema>;
export const targetKey = (t: Target) => [t.platform, t.arch, t.packageFormat].join("/");
export const fileSchema = z
    .strictObject({
        name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._+-]{0,199}$/),
        bytes: z.number().int().positive(),
        sha256: digest,
        publish: z.boolean(),
        installerFor: z
            .string()
            .regex(/^[A-Za-z0-9][A-Za-z0-9._+-]{0,195}\.zip$/)
            .optional(),
        repository: z.enum(["apt", "rpm"]).optional(),
        sparkle: z.boolean().optional(),
        sparkleSignature: z.base64().length(88).optional(),
        sparkleVersion: z
            .string()
            .regex(/^\d+(?:\.\d+){0,3}$/)
            .max(64)
            .optional(),
        arch: z.enum(["arm64", "x64", "universal"]).optional(),
        target: targetSchema
            .extend({
                format: z.enum(["zip", "tar_gz", "single_file"]),
            })
            .optional(),
    })
    .refine(
        (f) =>
            f.installerFor
                ? f.publish
                  && !f.target
                  && !f.repository
                  && !f.sparkle
                  && f.name === `${f.installerFor.slice(0, -4)}.dmg`
                : f.publish || f.target || f.repository || f.sparkle,
        "文件用途或关联安装包无效",
    )
    .refine(
        (f) =>
            !!f.arch === !!(f.repository || f.sparkle)
            && (!f.repository
                || (!f.target
                    && !f.sparkle
                    && f.name.endsWith(f.repository === "apt" ? ".deb" : ".rpm")))
            && (f.sparkle
                ? !!(
                      f.sparkleSignature
                      && f.sparkleVersion
                      && f.target?.platform === "macos"
                      && f.target.arch === f.arch
                  )
                : !f.sparkleSignature && !f.sparkleVersion),
        "分发文件信息不完整",
    );
export type FileInfo = z.infer<typeof fileSchema>;

const destinations = {
    repositories: z
        .array(z.enum(["apt", "rpm"]))
        .max(2)
        .refine((v) => v.length === new Set(v).size)
        .optional(),
    sparkle: z.boolean().optional(),
    mirrors: z.boolean().optional(),
};
export const translations = z
    .record(z.string().min(2).max(64), z.string().max(32768))
    .refine((notes) => JSON.stringify(notes).length <= 80000, "更新日志过长");

export const repositoryName = z
    .string()
    .regex(/^[a-zA-Z0-9-]+\/[a-zA-Z0-9_.-]+$/)
    .max(180)
    .refine((v) => !v.endsWith("/.") && !v.endsWith("/.."));
export const branchName = z
    .string()
    .regex(/^[\w][\w./-]{0,120}$/)
    .refine((v) => !v.includes(".."));

export const settingsSchema = z
    .strictObject({
        repository: repositoryName,
        repositoryId: z.number().int().positive(),
        ref: branchName,
        workflow,
        reusableWorkflows: z.array(workflow).max(16).default([]),
        ...destinations,
        baseline: z
            .strictObject({
                base: z.string().regex(/^\d+\.\d+\.\d+$/),
                code: z.int().positive().max(2147483647),
            })
            .optional(),
        versionRule: z.enum(["semver", "beta", "custom"]).optional(),
        retention: z.int().min(2).max(500).optional(),
        epoch: z.number().int().positive(),
        policyVersion: z.number().int().positive(),
        keys: z.array(publicKey).length(2),
        signerTokenHashes: z.array(digest).length(2),
        approvalKeys: z.array(approver).max(64),
        targetIds: z.array(z.uuid()).min(1).max(64),
        lifetimeHours: z.number().int().min(2).max(168),
        renewHours: z.number().int().positive(),
        schedule: z
            .strictObject({
                cron: z.string().min(9).max(96),
                timezone: z.string().min(1).max(64),
                versionFile: repositoryPath,
                basePointer: jsonPointer,
                codePointer: jsonPointer,
                suffix: identifier,
            })
            .refine((v) => v.basePointer !== v.codePointer)
            .nullable(),
        github: z
            .strictObject({
                prerelease: z.boolean(),
                followUps: z
                    .array(
                        z.strictObject({
                            workflow,
                            inputs: z.record(
                                z.string().regex(/^[\w-]{1,64}$/),
                                z.string().max(256),
                            ),
                        }),
                    )
                    .max(12)
                    .default([]),
            })
            .nullable(),
        enabled: z.boolean(),
    })
    .refine(
        (v) =>
            new Set(v.keys.map((k) => k.algorithm)).size === 2
            && new Set(v.signerTokenHashes).size === 2
            && new Set([v.workflow, ...v.reusableWorkflows]).size === v.reusableWorkflows.length + 1
            && new Set(v.targetIds).size === v.targetIds.length
            && v.renewHours < v.lifetimeHours
            && (v.schedule ? !v.github : v.approvalKeys.length > 0),
        "请检查双签密钥、令牌、目标和有效期，定时任务不得发布 GitHub",
    );
export type AutomationSettings = z.infer<typeof settingsSchema>;

export const approvalSchema = z.strictObject({
    id: z.uuid(),
    orgId: z.uuid(),
    projectId: z.uuid(),
    project: identifier,
    channelId: z.uuid(),
    channel: identifier,
    repositoryId: z.number().int().positive(),
    repository: z.string(),
    ref: z.string(),
    workflow,
    commit: z.string().regex(/^[0-9a-f]{40}$/),
    version: z
        .string()
        .regex(/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/)
        .max(64),
    versionCode: z.number().int().positive().max(2147483647),
    changes: z.string().max(32768),
    policyVersion: z.number().int().positive(),
    epoch: z.number().int().positive(),
    mode: z.enum(["manual", "scheduled"]),
    publishGithub: z.boolean(),
    targets: z.array(targetSchema).min(1).max(64),
    ...destinations,
    translations: translations.optional(),
    draftRevision: z.int().positive().optional(),
    macBuildNumber: z.int().positive().max(2147483647).optional(),
    baselineRelease: z.uuid().optional(),
    issuedAt: z.iso.datetime(),
    expiresAt: z.iso.datetime(),
});
export type Approval = z.infer<typeof approvalSchema>;
export const parseApproval = (bytes: string) => approvalSchema.parse(JSON.parse(bytes));

export function verifyApproval(data: string, key: string, signature: string, keys: string[]) {
    if (!keys.includes(key)) {
        throw ApiError.forbidden("APPROVER_UNKNOWN", "该设备未获频道授权");
    }
    const publicKey = createPublicKey({
        key: Buffer.from(key, "base64"),
        type: "spki",
        format: "der",
    });
    if (
        publicKey.asymmetricKeyType !== "ec"
        || publicKey.asymmetricKeyDetails?.namedCurve !== "prime256v1"
        || !verify(
            "sha256",
            Buffer.from(data),
            { key: publicKey, dsaEncoding: "ieee-p1363" },
            Buffer.from(signature, "base64"),
        )
    ) {
        throw ApiError.forbidden("APPROVAL_INVALID", "发布授权验签失败");
    }
}

export const signatureSchema = z.strictObject({ keyid: digest, sig: base64 });
export type Signature = z.infer<typeof signatureSchema>;
export type SignedHead = { payloadType: string; payload: string; signatures: Signature[] };

export function verifyHead(head: string, signature: Signature, settings: AutomationSettings) {
    verifyDsse(head, signature, settings.keys, headType, 2048);
}

export function verifyDsse(
    payload: string,
    signature: Signature,
    keys: AutomationSettings["keys"],
    type: string,
    limit: number,
) {
    const input = Buffer.from(
        `DSSEv1 ${Buffer.byteLength(type)} ${type} ${Buffer.byteLength(payload)} ${payload}`,
    );
    const entry = keys.find((k) => k.keyid === signature.keyid);
    if (!entry || input.length > limit) {
        throw ApiError.forbidden();
    }
    const key = createPublicKey({
        key: Buffer.from(entry.spkiBase64, "base64"),
        type: "spki",
        format: "der",
    });
    const sig = Buffer.from(signature.sig, "base64");
    const valid =
        entry.algorithm === "ml-dsa-87"
            ? verify(null, input, key, sig)
            : verify(
                  "sha512",
                  input,
                  { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 64 },
                  sig,
              );
    if (!valid) {
        throw ApiError.badRequest("SIGNATURE_INVALID", "频道签名无效");
    }
}
