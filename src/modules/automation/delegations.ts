import { invalidateChannelHeadCache } from "@/infrastructure/cache/public-cache";
import { type Database, getDb } from "@/infrastructure/db";
import {
    automationChannels,
    automationPlans,
    channels,
    channelSparklePointers,
    organizations,
    projectDelegations,
    projects,
    signingKeys,
    sparklePublications,
} from "@/infrastructure/db/schema";
import { ApiError } from "@/infrastructure/http/errors";
import { bumpOrganizationPolicy, requireLockedProjectRole } from "@/modules/access/service";
import { recordAudit } from "@/modules/audit/service";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { digest, headType, publicKey, sha256, signatureSchema, verifyDsse } from "./protocol";

type Reader = Pick<Database, "select" | "selectDistinctOn">;
const policyType = "application/vnd.apiv3.channel-policy.v1+json";
const document = z.strictObject({
    roots: z.array(publicKey).length(2),
    delegation: z.strictObject({
        payloadType: z.literal(policyType),
        payload: z.base64(),
        signatures: z.array(signatureSchema).length(2),
    }),
});
const payloadSchema = z.strictObject({
    version: z.literal(1),
    revision: z.int().positive().max(2147483647),
    expiresAt: z.iso.datetime(),
    policies: z.array(z.object({ channelId: z.uuid() }).passthrough()).min(1),
});

const feedKeys = z
    .array(
        z.object({
            scheme: z.enum(["ml-dsa-87", "rsa-4096"]),
            keyId: digest,
        }),
    )
    .length(2);

function policyPayload(bundle: string) {
    const { delegation } = document.parse(JSON.parse(bundle));
    return payloadSchema.parse(JSON.parse(Buffer.from(delegation.payload, "base64").toString()));
}

export async function delegatedSparkleKeys(
    db: Reader,
    projectId: string,
    channelId: string,
    renewal: boolean,
) {
    if (!renewal) {
        const row = await currentDelegation(db, projectId, channelId);
        if (!row) {
            return null;
        }
        const policy = policyPayload(row.bundle).policies.find((p) => p.channelId === channelId);
        return feedKeys.parse(policy?.sparkleKeys);
    }
    const [live] = await db
        .select({ digest: automationChannels.delegationSha })
        .from(automationChannels)
        .where(eq(automationChannels.channelId, channelId));
    if (!live?.digest) {
        return null;
    }
    const [row] = await db
        .select()
        .from(projectDelegations)
        .where(
            and(
                eq(projectDelegations.projectId, projectId),
                eq(projectDelegations.digest, live.digest),
            ),
        );
    if (!row || sha256(row.bundle) !== live.digest || row.expiresAt <= new Date()) {
        throw ApiError.conflict("DELEGATION_REQUIRED", "当前频道的 Sparkle 授权不可用");
    }
    const policy = policyPayload(row.bundle).policies.find((p) => p.channelId === channelId);
    return feedKeys.parse(policy?.sparkleKeys);
}

export async function projectPolicies(db: Reader, projectId: string, feedKeyIds?: string[]) {
    const rows = await db
        .select({
            channelId: channels.id,
            orgId: projects.organizationId,
            project: projects.slug,
            channel: channels.slug,
            settings: automationChannels.settings,
        })
        .from(automationChannels)
        .innerJoin(channels, eq(channels.id, automationChannels.channelId))
        .innerJoin(projects, eq(projects.id, channels.projectId))
        .where(eq(projects.id, projectId))
        .orderBy(asc(channels.slug));
    const keys = rows.some((r) => r.settings.sparkle)
        ? await db
              .selectDistinctOn([signingKeys.scheme], {
                  scheme: signingKeys.scheme,
                  keyId: signingKeys.keyId,
                  spkiBase64: signingKeys.publicKeyDer,
              })
              .from(signingKeys)
              .where(
                  and(
                      eq(signingKeys.projectId, projectId),
                      eq(signingKeys.usage, "sparkle_feed"),
                      eq(signingKeys.state, "active"),
                      feedKeyIds ? inArray(signingKeys.keyId, feedKeyIds) : undefined,
                  ),
              )
              .orderBy(signingKeys.scheme, desc(signingKeys.createdAt), desc(signingKeys.id))
        : [];
    return rows.map(({ settings, ...scope }) => ({
        ...scope,
        projectId,
        payloadType: headType,
        epoch: settings.epoch,
        policyVersion: settings.policyVersion,
        keys: settings.keys,
        ...(settings.sparkle ? { sparkleKeys: keys } : {}),
    }));
}

async function latest(db: Reader, projectId: string) {
    const [row] = await db
        .select()
        .from(projectDelegations)
        .where(eq(projectDelegations.projectId, projectId))
        .orderBy(desc(projectDelegations.revision))
        .limit(1);
    return row;
}

export async function delegationInfo(projectId: string) {
    const row = await latest(getDb(), projectId);
    return row
        ? {
              revision: row.revision,
              expiresAt: row.expiresAt.toISOString(),
              fingerprints: document.parse(JSON.parse(row.bundle)).roots.map((k) => k.keyid),
          }
        : null;
}

export const registration = z.strictObject({
    fingerprints: z.array(digest).length(2),
    bundle: document,
});

export async function registerDelegation(
    projectId: string,
    userId: string,
    input: z.infer<typeof registration>,
) {
    const { bundle, fingerprints } = input;
    const { roots, delegation } = bundle;
    const bytes = Buffer.from(delegation.payload, "base64");
    const text = bytes.toString("utf8");
    const invalid = () =>
        ApiError.badRequest("DELEGATION_INVALID", "请核对根公钥指纹、签名及频道策略");
    if (
        Buffer.from(text).compare(bytes)
        || new Set(roots.map((k) => k.algorithm)).size !== 2
        || !roots.every((k) => fingerprints.includes(k.keyid))
        || !roots.every((k) => delegation.signatures.some((s) => s.keyid === k.keyid))
    ) {
        throw invalid();
    }
    for (const sig of delegation.signatures) {
        verifyDsse(text, sig, roots, policyType, 1024 * 1024);
    }
    const data = payloadSchema.parse(JSON.parse(text));
    const canonical = JSON.stringify(bundle);
    const hash = sha256(canonical);
    const saved = await getDb().transaction(async (tx) => {
        const access = await requireLockedProjectRole(tx, userId, projectId, "owner", "update");
        await bumpOrganizationPolicy(tx, access.organizationId);
        const [project] = await tx
            .select({
                organizationId: projects.organizationId,
                slug: projects.slug,
                orgSlug: organizations.slug,
            })
            .from(projects)
            .innerJoin(organizations, eq(organizations.id, projects.organizationId))
            .where(eq(projects.id, projectId))
            .for("update");
        if (!project) {
            throw invalid();
        }
        const current = await latest(tx, projectId);
        const policies = await projectPolicies(tx, projectId);
        if (
            current
            && !document
                .parse(JSON.parse(current.bundle))
                .roots.every((k) => fingerprints.includes(k.keyid))
        ) {
            throw invalid();
        }
        if (
            data.revision !== (current?.revision ?? 0) + 1
            || Date.parse(data.expiresAt) <= Date.now()
            || !isDeepStrictEqual(data.policies, policies)
            || policies.some((p) => p.sparkleKeys && p.sparkleKeys.length !== 2)
        ) {
            throw invalid();
        }
        const used = new Set(roots.map((k) => k.keyid));
        for (const policy of policies) {
            for (const key of policy.keys) {
                if (used.has(key.keyid)) {
                    throw invalid();
                }
                used.add(key.keyid);
            }
        }
        if (policies.some((p) => p.sparkleKeys?.some((k) => used.has(k.keyId)))) {
            throw invalid();
        }
        await tx.insert(projectDelegations).values({
            projectId,
            revision: data.revision,
            digest: hash,
            bundle: canonical,
            expiresAt: new Date(data.expiresAt),
        });
        for (const policy of policies) {
            const [config] = await tx
                .select()
                .from(automationChannels)
                .where(eq(automationChannels.channelId, policy.channelId))
                .for("update");
            if (!config?.signedHead) {
                continue;
            }
            const head = JSON.parse(
                Buffer.from(config.signedHead.payload, "base64").toString("utf8"),
            );
            const feeds = await tx
                .select({ policy: sparklePublications.signaturePolicySnapshot })
                .from(channelSparklePointers)
                .innerJoin(
                    sparklePublications,
                    eq(sparklePublications.id, channelSparklePointers.publicationId),
                )
                .where(eq(channelSparklePointers.channelId, policy.channelId));
            const compatible = policy.sparkleKeys
                ? feeds.length > 0
                  && feeds.every((feed) =>
                      isDeepStrictEqual(feed.policy.required, feedKeys.parse(policy.sparkleKeys)),
                  )
                : feeds.length === 0;
            if (
                compatible
                && head.epoch === policy.epoch
                && head.policyVersion === policy.policyVersion
                && policy.keys.every((k) =>
                    config.signedHead!.signatures.some((s) => s.keyid === k.keyid),
                )
            ) {
                await tx
                    .update(automationChannels)
                    .set({ delegationSha: hash })
                    .where(eq(automationChannels.channelId, policy.channelId));
            } else if (config.currentId) {
                const [building] = await tx
                    .select({ id: automationPlans.id })
                    .from(automationPlans)
                    .where(
                        and(
                            isNull(automationPlans.publishedAt),
                            isNull(automationPlans.preparation),
                            inArray(automationPlans.state, [
                                "queued",
                                "dispatching",
                                "building",
                                "signing",
                            ]),
                            sql`${automationPlans.approval}::jsonb->>'baselineRelease' = ${config.currentId}`,
                        ),
                    )
                    .limit(1);
                if (building) {
                    throw ApiError.conflict(
                        "BASELINE_IN_USE",
                        "仍有定时发布正在使用当前授权，请在签名完成后登记新授权",
                    );
                }
            }
        }
        await recordAudit(tx, {
            organizationId: project.organizationId,
            actorUserId: userId,
            targetId: projectId,
            targetType: "project",
            action: "automation.delegated",
            metadata: { revision: data.revision, digest: hash, expiresAt: data.expiresAt },
        });
        return {
            revision: data.revision,
            digest: hash,
            orgSlug: project.orgSlug,
            projectSlug: project.slug,
        };
    });
    await invalidateChannelHeadCache({
        orgSlug: saved.orgSlug,
        projectSlug: saved.projectSlug,
    });
    return { revision: saved.revision, digest: saved.digest };
}

export async function currentDelegation(db: Reader, projectId: string, channelId: string) {
    const row = await latest(db, projectId);
    if (!row) {
        return null;
    }
    const payload = policyPayload(row.bundle);
    const authorized = payload.policies.find((p) => p.channelId === channelId);
    const feedKeyIds = authorized?.sparkleKeys
        ? feedKeys.parse(authorized.sparkleKeys).map((key) => key.keyId)
        : undefined;
    const policy = (await projectPolicies(db, projectId, feedKeyIds)).find(
        (p) => p.channelId === channelId,
    );
    if (
        !policy
        || row.expiresAt.getTime() <= Date.now()
        || !isDeepStrictEqual(authorized, policy)
    ) {
        throw ApiError.conflict("DELEGATION_REQUIRED", "请先为此频道登记有效的根签名授权");
    }
    return row;
}
