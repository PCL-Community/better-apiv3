import { invalidateChannelHeadCache } from "@/infrastructure/cache/public-cache";
import { type Database, getDb } from "@/infrastructure/db";
import {
    artifacts,
    automationChannels,
    automationFiles,
    type AutomationPlan,
    automationPlans,
    channelRepoMemberships,
    channelRepoPointers,
    channels,
    channelSparklePointers,
    type DistributionJob,
    distributionJobs,
    objectMirrorStates,
    organizations,
    projectRepoConfigs,
    projects,
    projectSparkleConfigs,
    repoPackages,
    repoPublications,
    signingKeys,
    sparkleArtifactMetadata,
    sparklePublications,
    storageMirrors,
} from "@/infrastructure/db/schema";
import { getConfig } from "@/infrastructure/config";
import { getLogger } from "@/infrastructure/http/logger";
import { sparklePublicationKey } from "@/infrastructure/storage/keys";
import { getStorageBucket, putObject, readObjectBytes } from "@/infrastructure/storage/s3";
import { recordAudit } from "@/modules/audit/service";
import { enqueueMirrorSync } from "@/modules/mirrors/sync";
import { signAppcast, signRepoEntry } from "@/modules/repositories/distribution-signing";
import {
    invalidateRepoCacheForProject,
    requireActiveRepoOpenPgpKeys,
    verifyRepoPublication,
} from "@/modules/repositories/service";
import {
    buildSparkleXmlArtifacts,
    invalidateSparkleCacheForProject,
    requireActiveSparkleKeys,
    verifySparklePublication,
} from "@/modules/sparkle/service";
import { and, desc, eq, inArray, isNull, lte, notInArray, or, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { processBuildRepoSnapshot } from "../../../worker/processors/build-repo-snapshot";
import { admitRepoPackage } from "../../../worker/processors/verify-repo-package";
import { delegatedSparkleKeys } from "./delegations";
import {
    type Approval,
    type AutomationSettings,
    fileSchema,
    parseApproval,
    sha256,
} from "./protocol";
import type { describeRepositoryPackages } from "./repository-packages";
import { planFiles } from "./signing";

type SourceFile = Awaited<ReturnType<typeof planFiles>>[number];
type Destination = Pick<DistributionJob, "destination" | "arch">;
type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

const matches = (job: DistributionJob) =>
    and(
        eq(distributionJobs.planId, job.planId),
        eq(distributionJobs.destination, job.destination),
        eq(distributionJobs.arch, job.arch),
    );

function destinations(a: Approval, settings: AutomationSettings) {
    const jobs: Destination[] = [];
    const archs = (platform: string) => {
        const result = new Set(a.targets.filter((t) => t.platform === platform).map((t) => t.arch));
        if (!result.size) {
            throw new Error(`频道没有配置 ${platform} 构建目标`);
        }
        return Array.from(result);
    };
    if (settings.mirrors) {
        jobs.push({ destination: "mirrors", arch: "all" });
    }
    for (const repository of settings.repositories ?? []) {
        const linux = archs("linux");
        if (repository === "apt") {
            jobs.push({ destination: "apt", arch: "all" });
        } else {
            for (const arch of linux) {
                jobs.push({ destination: "rpm", arch });
            }
        }
    }
    if (settings.sparkle) {
        for (const arch of archs("macos")) {
            jobs.push({ destination: "sparkle", arch });
        }
    }
    return jobs;
}

type MirrorTarget = Pick<SourceFile, "objectKey" | "meta">;
const optionalMirrorWaitMs = 60_000;

async function resolveMirrorUrls(
    tx: Tx,
    a: Approval,
    files: MirrorTarget[],
    signed?: Map<string, string[]>,
) {
    const mirrors = await tx
        .select()
        .from(storageMirrors)
        .where(and(eq(storageMirrors.projectId, a.projectId), eq(storageMirrors.enabled, true)))
        .orderBy(storageMirrors.priority, storageMirrors.createdAt, storageMirrors.id)
        .for("share");
    if (!mirrors.length) {
        throw new Error("未配置可用镜像");
    }
    const targets = files.filter((file) => file.meta.target);
    if (!targets.length || (signed && signed.size !== targets.length)) {
        throw new Error("镜像清单与构建目标不匹配");
    }
    const states = await tx
        .select()
        .from(objectMirrorStates)
        .where(
            and(
                eq(objectMirrorStates.projectId, a.projectId),
                inArray(
                    objectMirrorStates.objectKey,
                    targets.map((file) => file.objectKey),
                ),
            ),
        )
        .for("share");
    const byKey = new Map(states.map((row) => [`${row.mirrorId}/${row.objectKey}`, row]));
    const urls: Record<string, string[]> = Object.create(null);
    let waiting = false;
    for (const { objectKey, meta } of targets) {
        const ready = new Set<string>();
        let firstTransfer = false;
        const expected = signed?.get(meta.name);
        for (const mirror of mirrors) {
            const url = `${mirror.publicBaseUrl.replace(/\/+$/, "")}/${objectKey}`;
            const state = byKey.get(`${mirror.id}/${objectKey}`);
            if (
                state?.state === "ready"
                && state.verifiedAt
                && state.objectSize === meta.bytes
                && state.objectSha256 === meta.sha256
                && state.remoteSha256 === meta.sha256
                && state.remoteSize === meta.bytes
                && url.startsWith("https://")
            ) {
                ready.add(url);
                if (signed && mirror.required && !expected?.includes(url)) {
                    throw new Error(`已签名索引未包含必需的镜像 ${mirror.name}`);
                }
            } else if (signed) {
                if (mirror.required) {
                    throw new Error(`镜像 ${mirror.name} 已不可用`);
                }
            } else if (!mirror.required) {
                if (
                    state
                    && ((state.state === "pending" && state.attempts === 0)
                        || (state.state === "syncing" && state.attempts === 1))
                    && Date.now() - state.updatedAt.getTime() < optionalMirrorWaitMs
                ) {
                    firstTransfer = true;
                }
            } else if (state?.state === "ready") {
                throw new Error(`镜像 ${mirror.name} 的校验记录与构建产物不一致`);
            } else if (
                state?.state === "cancelled"
                || (state?.state === "failed" && !state.nextRetryAt)
            ) {
                throw new Error(`镜像 ${mirror.name} 同步失败，${state.errorCode}`);
            } else {
                waiting = true;
            }
        }
        if (signed && (!expected || expected.some((url) => !ready.has(url)))) {
            throw new Error("已签名索引中的镜像已停用、地址已变更或同步状态失效");
        }
        if (ready.size) {
            urls[meta.name] = Array.from(ready);
        } else if (firstTransfer) {
            waiting = true;
        }
    }
    return waiting ? null : urls;
}

export async function verifyIndexMirrors(tx: Tx, plan: AutomationPlan) {
    const a = parseApproval(plan.approval);
    if (!a.mirrors) {
        return;
    }
    if (!plan.indexBytes || sha256(plan.indexBytes) !== plan.indexSha) {
        throw new Error("镜像缺少已验证的更新索引");
    }
    const index = JSON.parse(plan.indexBytes) as {
        targets: { name: string; mirrors?: string[] }[];
    };
    const signed = new Map(index.targets.map((target) => [target.name, target.mirrors ?? []]));
    const files = await tx
        .select()
        .from(automationFiles)
        .where(and(eq(automationFiles.planId, a.id), eq(automationFiles.derived, false)));
    await resolveMirrorUrls(
        tx,
        a,
        files.map((row) => ({
            objectKey: row.objectKey,
            meta: fileSchema.parse(JSON.parse(row.metadata)),
        })),
        signed,
    );
}

export async function prepareMirrorsForIndex(
    plan: AutomationPlan,
    settings: AutomationSettings,
): Promise<Record<string, string[]> | null> {
    const a = parseApproval(plan.approval);
    if (!!a.mirrors !== !!settings.mirrors) {
        throw new Error("发布批准的镜像配置已变更");
    }
    if (!settings.mirrors) {
        return {};
    }
    const db = getDb();
    const files = (await planFiles(plan.id)).filter((file) => file.meta.target);
    const jobKey = and(
        eq(distributionJobs.planId, plan.id),
        eq(distributionJobs.destination, "mirrors"),
    );
    await db
        .insert(distributionJobs)
        .values({
            planId: plan.id,
            destination: "mirrors",
            arch: "all",
        })
        .onConflictDoNothing();
    const [job] = await db.select().from(distributionJobs).where(jobKey);
    try {
        await db.update(distributionJobs).set({ state: "preparing", error: null }).where(jobKey);
        const result = await db.transaction(async (tx) => {
            for (const { objectKey, meta } of files) {
                if (job?.state === "failed") {
                    await tx
                        .delete(objectMirrorStates)
                        .where(
                            and(
                                eq(objectMirrorStates.projectId, a.projectId),
                                eq(objectMirrorStates.objectKey, objectKey),
                                inArray(objectMirrorStates.state, ["failed", "cancelled"]),
                            ),
                        );
                }
                await enqueueMirrorSync(tx, {
                    organizationId: a.orgId,
                    projectId: a.projectId,
                    objectKey,
                    objectSize: meta.bytes,
                    objectSha256: meta.sha256,
                });
            }
            return resolveMirrorUrls(tx, a, files);
        });
        if (result) {
            await db.update(distributionJobs).set({ state: "ready" }).where(jobKey);
        }
        return result;
    } catch (error) {
        await db
            .update(distributionJobs)
            .set({
                state: "failed",
                error: error instanceof Error ? error.message.slice(0, 512) : "镜像同步失败",
            })
            .where(jobKey);
        throw error;
    }
}

function repoArch(job: Destination) {
    return job.destination === "apt" ? null : job.arch === "x64" ? "x86_64" : "aarch64";
}

async function repoState(db: Pick<Database, "select">, a: Approval, job: Destination) {
    const format = job.destination;
    if (format !== "apt" && format !== "rpm") {
        throw new Error("无效的软件源");
    }
    const [config] = await db
        .select()
        .from(projectRepoConfigs)
        .where(
            and(
                eq(projectRepoConfigs.projectId, a.projectId),
                eq(projectRepoConfigs.format, format),
            ),
        );
    if (!config?.enabled) {
        throw new Error(`${format.toUpperCase()} 软件源未启用`);
    }
    const [plan] = await db
        .select({
            bytes: automationPlans.indexBytes,
            digest: automationPlans.indexSha,
        })
        .from(automationPlans)
        .where(eq(automationPlans.id, a.id));
    if (!plan?.bytes || sha256(plan.bytes) !== plan.digest) {
        throw new Error("软件源缺少已验证的更新索引");
    }
    const index = JSON.parse(plan.bytes) as {
        targets: { repositoryPackages?: Awaited<ReturnType<typeof describeRepositoryPackages>> }[];
    };
    const pins = index.targets
        .flatMap((target) => target.repositoryPackages ?? [])
        .filter((pkg) => pkg.repository === format);
    const trust = pins[0];
    if (!trust?.fingerprints.length || pins.some((p) => p.keySha256 !== trust.keySha256)) {
        throw new Error("软件源密钥与已签名索引不匹配");
    }
    const arch = repoArch(job);
    const [pointer] = await db
        .select()
        .from(channelRepoPointers)
        .where(
            and(
                eq(channelRepoPointers.channelId, a.channelId),
                eq(channelRepoPointers.format, format),
                eq(channelRepoPointers.repoArchKey, arch ?? "__all__"),
            ),
        );
    const packages = await db
        .select({ pkg: repoPackages })
        .from(channelRepoMemberships)
        .innerJoin(repoPackages, eq(channelRepoMemberships.repoPackageId, repoPackages.id))
        .where(
            and(
                eq(channelRepoMemberships.channelId, a.channelId),
                eq(channelRepoMemberships.format, format),
                isNull(channelRepoMemberships.removedAt),
                eq(repoPackages.state, "verified"),
                arch ? eq(repoPackages.repoArch, arch) : undefined,
            ),
        )
        .orderBy(desc(channelRepoMemberships.addedAt), repoPackages.id);
    const previousId = pointer?.publicationId ?? null;
    const [channel] = await db
        .select({
            paused: automationChannels.paused,
            currentId: automationChannels.currentId,
        })
        .from(automationChannels)
        .where(eq(automationChannels.channelId, a.channelId));
    const pausedId = channel?.paused ? channel.currentId : null;
    const configHash = sha256(
        JSON.stringify([config, pausedId, packages.map((row) => row.pkg.id)]),
    );
    return { config, previousId, configHash, format, packages, arch, pausedId, trust };
}

async function reserve(
    job: DistributionJob,
    previousId: string | null,
    configHash: string,
    packageIds: string[],
    renewal: boolean,
    paused: boolean,
) {
    const db = getDb();
    const pendingHash = sha256(JSON.stringify([previousId, configHash, packageIds, paused]));
    const pendingId = renewal ? job.pendingPublicationId : job.publicationId;
    const reusable = renewal
        ? job.pendingHash === pendingHash
        : job.previousId === previousId
          && job.configHash === configHash
          && JSON.stringify(job.packageIds) === JSON.stringify(packageIds);
    if (pendingId && reusable) {
        const [entry] =
            job.destination === "sparkle"
                ? await db
                      .select({
                          expires: sparklePublications.expiresAt,
                          state: sparklePublications.state,
                      })
                      .from(sparklePublications)
                      .where(eq(sparklePublications.id, pendingId))
                : await db
                      .select({
                          expires: repoPublications.validUntil,
                          state: repoPublications.state,
                      })
                      .from(repoPublications)
                      .where(eq(repoPublications.id, pendingId));
        if (
            !entry
            || (entry.expires
                && entry.expires > new Date()
                && ["awaiting_signature", "verified"].includes(entry.state))
        ) {
            return pendingId;
        }
    }
    const publicationId = randomUUID();
    await db.transaction(async (tx) => {
        const [saved] = await tx
            .update(distributionJobs)
            .set(
                renewal
                    ? { pendingPublicationId: publicationId, pendingHash }
                    : { previousId, configHash, publicationId, packageIds },
            )
            .where(
                and(matches(job), renewal ? eq(distributionJobs.retryAt, job.retryAt!) : undefined),
            )
            .returning({ id: distributionJobs.planId });
        if (!saved) {
            throw new Error("分发任务已发生变化");
        }
        if (!pendingId) {
            return;
        }
        if (job.destination === "sparkle") {
            await tx
                .update(sparklePublications)
                .set({ state: "rejected" })
                .where(
                    and(
                        eq(sparklePublications.id, pendingId),
                        isNull(sparklePublications.publishedAt),
                    ),
                );
        } else {
            await tx
                .update(repoPublications)
                .set({ state: "rejected", deleteAfterAt: new Date() })
                .where(
                    and(eq(repoPublications.id, pendingId), isNull(repoPublications.publishedAt)),
                );
        }
    });
    return publicationId;
}

async function prepareRepo(
    a: Approval,
    job: DistributionJob,
    files: SourceFile[],
    renewal = false,
    paused = false,
) {
    const db = getDb();
    const { config, previousId, configHash, format, packages, arch, pausedId, trust } =
        await repoState(db, a, job);
    const fingerprints = (await requireActiveRepoOpenPgpKeys(a.projectId, format))
        .map((k) => k.fingerprint.toUpperCase())
        .filter((fp) => trust.fingerprints.includes(fp));
    if (!fingerprints.length) {
        throw new Error("已签名索引中的软件源密钥均已停用");
    }
    const packageIds: string[] = [];
    const versions = new Set<string>();
    if (!renewal) {
        const requested = new Set(
            a.targets.filter((t) => t.platform === "linux").map((t) => t.arch),
        );
        for (const arch of requested) {
            if (job.arch !== "all" && job.arch !== arch) {
                continue;
            }
            const matches = files.filter(
                (f) => f.meta.repository === format && f.meta.arch === arch,
            );
            if ((arch !== "arm64" && arch !== "x64") || matches.length !== 1) {
                throw new Error(`${format.toUpperCase()} ${arch} 缺少唯一的安装包`);
            }
            const { meta, objectKey } = matches[0]!;
            packageIds.push(
                await admitRepoPackage({
                    organizationId: a.orgId,
                    projectId: a.projectId,
                    releaseId: a.id,
                    format,
                    arch,
                    objectKey,
                    sha256: meta.sha256,
                    size: meta.bytes,
                }),
            );
        }
        versions.add(a.id);
    }
    for (const { pkg } of packages) {
        if (pkg.releaseId === pausedId || (paused && pkg.releaseId === a.id)) {
            continue;
        }
        if (
            !a.targets.some(
                (target) =>
                    target.platform === "linux"
                    && (target.arch === "x64"
                        ? ["amd64", "x86_64"]
                        : ["arm64", "aarch64"]
                    ).includes(pkg.repoArch),
            )
        ) {
            continue;
        }
        if (versions.size < config.maxVersionsPerChannel || versions.has(pkg.releaseId)) {
            versions.add(pkg.releaseId);
            if (!packageIds.includes(pkg.id)) {
                packageIds.push(pkg.id);
            }
        }
    }
    const publicationId = await reserve(job, previousId, configHash, packageIds, renewal, paused);
    const findEntry = async () =>
        (await db.select().from(repoPublications).where(eq(repoPublications.id, publicationId)))[0];
    let entry = await findEntry();
    if (!entry) {
        await processBuildRepoSnapshot({
            organizationId: a.orgId,
            projectId: a.projectId,
            packageIds,
            publicationId,
            payload: {
                channelId: a.channelId,
                format,
                repoArch: arch,
                source: paused ? "withdrawal" : renewal ? "renewal" : "release",
            },
        });
        entry = await findEntry();
    }
    if (!entry?.unsignedEntryKey || !entry.unsignedEntrySha256) {
        throw new Error("未找到可签名的软件源索引");
    }
    if (entry.state !== "verified") {
        const bytes = await readObjectBytes({ key: entry.unsignedEntryKey });
        const signatures = await signRepoEntry({
            destination: format,
            projectId: a.projectId,
            channelId: a.channelId,
            planId: a.id,
            publicationId,
            sha256: entry.unsignedEntrySha256,
            bytes,
            fingerprints,
        });
        await verifyRepoPublication(a.orgId, a.projectId, publicationId, signatures, fingerprints);
    }
    return { ...job, publicationId, previousId, packageIds, configHash };
}

async function sparkleState(
    db: Pick<Database, "select" | "selectDistinctOn">,
    a: Approval,
    targetId: string,
    renewal: boolean,
) {
    const [config] = await db
        .select()
        .from(projectSparkleConfigs)
        .where(eq(projectSparkleConfigs.projectId, a.projectId));
    if (!config?.enabled) {
        throw new Error("Sparkle 分发未启用");
    }
    const [pointer] = await db
        .select({
            publicationId: channelSparklePointers.publicationId,
            policy: sparklePublications.signaturePolicySnapshot,
        })
        .from(channelSparklePointers)
        .innerJoin(
            sparklePublications,
            eq(sparklePublications.id, channelSparklePointers.publicationId),
        )
        .where(
            and(
                eq(channelSparklePointers.channelId, a.channelId),
                eq(channelSparklePointers.targetId, targetId),
            ),
        );
    const delegated = await delegatedSparkleKeys(db, a.projectId, a.channelId, renewal);
    const previous = pointer?.policy.required as { scheme: string; keyId: string }[] | undefined;
    if (renewal && (!previous || (delegated && !isDeepStrictEqual(delegated, previous)))) {
        throw new Error("在线 Appcast 与当前频道授权不匹配");
    }
    const required = await requireActiveSparkleKeys(
        a.projectId,
        delegated ?? (renewal ? previous : null),
        db,
    );
    return {
        required,
        previousId: pointer?.publicationId ?? null,
        configHash: sha256(JSON.stringify([config, required])),
    };
}

async function prepareSparkle(
    a: Approval,
    job: DistributionJob,
    files: SourceFile[],
    renewal = false,
    paused = false,
) {
    const matches = files.filter((f) => f.meta.sparkle && f.meta.arch === job.arch);
    const file = matches[0];
    if (
        matches.length !== 1
        || !file?.targetId
        || !file.meta.sparkleSignature
        || !file.meta.sparkleVersion
    ) {
        throw new Error(`Sparkle ${job.arch} 缺少已签名的 macOS 更新包`);
    }
    const targetId = file.targetId;
    const db = getDb();
    const { previousId, configHash, required } = await sparkleState(db, a, targetId, renewal);
    const [artifact] = await db
        .select()
        .from(artifacts)
        .where(
            and(
                eq(artifacts.releaseId, a.id),
                eq(artifacts.targetId, targetId),
                eq(artifacts.objectKey, file.objectKey),
                eq(artifacts.sha256, file.meta.sha256),
                eq(artifacts.size, file.meta.bytes),
            ),
        );
    if (!artifact) {
        throw new Error("Sparkle 目标缺少已验证的 macOS 构建产物");
    }
    await db
        .insert(sparkleArtifactMetadata)
        .values({
            organizationId: a.orgId,
            projectId: a.projectId,
            artifactId: artifact.id,
            sparkleVersion: file.meta.sparkleVersion,
            shortVersionString: a.version,
        })
        .onConflictDoNothing();
    const publicationId = await reserve(job, previousId, configHash, [], renewal, paused);
    const [entry] = await db
        .select()
        .from(sparklePublications)
        .where(eq(sparklePublications.id, publicationId));
    if (!entry) {
        const [last] = await db
            .select()
            .from(sparklePublications)
            .where(
                and(
                    eq(sparklePublications.channelId, a.channelId),
                    eq(sparklePublications.targetId, targetId),
                ),
            )
            .orderBy(desc(sparklePublications.publicationSequence))
            .limit(1);
        const publicationSequence = (last?.publicationSequence ?? 0) + 1;
        const deploymentSequence = (last?.deploymentSequence ?? 0) + (renewal ? 0 : 1);
        const publishedAt = new Date();
        const expiresAt = new Date(
            publishedAt.getTime() + getConfig().distribution.manifestExpiry * 86400000,
        );
        const built = await buildSparkleXmlArtifacts({
            projectId: a.projectId,
            channelId: a.channelId,
            targetId,
            kind: paused ? "pause" : "release",
            releaseId: a.id,
            deploymentSequence,
            publicationSequence,
            keys: required,
            publishedAt,
            expiresAt,
            edSignature: file.meta.sparkleSignature,
        });
        const objectKey = sparklePublicationKey({ projectId: a.projectId, sha256: built.sha256 });
        await putObject({
            bucket: getStorageBucket(),
            key: objectKey,
            body: built.bytes,
            contentType: "application/rss+xml; charset=utf-8",
            cacheControl: "public, max-age=31536000, immutable",
        });
        await db.insert(sparklePublications).values({
            id: publicationId,
            organizationId: a.orgId,
            projectId: a.projectId,
            channelId: a.channelId,
            targetId,
            releaseId: a.id,
            deploymentSequence,
            publicationSequence,
            objectKey,
            sha256: built.sha256,
            signaturePolicySnapshot: built.signaturePolicy,
            expiresAt,
            kind: paused ? "pause" : renewal ? "renewal" : "release",
            renewedFromId: renewal ? previousId : null,
        });
    }
    if (entry?.state !== "verified") {
        const [publication] = await db
            .select()
            .from(sparklePublications)
            .where(eq(sparklePublications.id, publicationId));
        if (!publication) {
            throw new Error("未找到可签名的 Appcast");
        }
        const signatures = await signAppcast({
            destination: "sparkle",
            projectId: a.projectId,
            channelId: a.channelId,
            planId: a.id,
            publicationId,
            sha256: publication.sha256,
            required,
            bytes: await readObjectBytes({ key: publication.objectKey }),
        });
        await verifySparklePublication(a.orgId, a.projectId, publicationId, signatures);
    }
    return { ...job, publicationId, previousId, configHash };
}

export async function prepareDistribution(plan: AutomationPlan, settings: AutomationSettings) {
    const a = parseApproval(plan.approval);
    const requests = destinations(a, settings);
    if (!requests.length) {
        return true;
    }
    const db = getDb();
    await db
        .insert(distributionJobs)
        .values(requests.map((item) => ({ planId: plan.id, ...item })))
        .onConflictDoNothing();
    const rows = await db
        .select()
        .from(distributionJobs)
        .where(eq(distributionJobs.planId, plan.id));
    const files = await planFiles(plan.id);
    for (const request of requests) {
        const job = rows.find(
            (item) => item.destination === request.destination && item.arch === request.arch,
        )!;
        if (job.state === "active" || (job.state === "ready" && job.destination !== "mirrors")) {
            continue;
        }
        await db
            .update(distributionJobs)
            .set({ state: "preparing", error: null })
            .where(matches(job));
        try {
            if (job.destination === "mirrors") {
                await db.transaction((tx) => verifyIndexMirrors(tx, plan));
            } else if (job.destination === "sparkle") {
                await prepareSparkle(a, job, files);
            } else {
                await prepareRepo(a, job, files);
            }
            await db.update(distributionJobs).set({ state: "ready" }).where(matches(job));
        } catch (error) {
            await db
                .update(distributionJobs)
                .set({
                    state: "failed",
                    error: error instanceof Error ? error.message.slice(0, 512) : "分发准备失败",
                })
                .where(matches(job));
            throw error;
        }
    }
    return true;
}

function checkCurrent(
    job: DistributionJob,
    state: { previousId: string | null; configHash: string },
) {
    if (job.previousId !== state.previousId || job.configHash !== state.configHash) {
        throw new Error("生效版本或分发设置发生变化，需重新准备分发");
    }
}

async function activateRepo(tx: Tx, a: Approval, job: DistributionJob, now: Date) {
    const state = await repoState(tx, a, job);
    checkCurrent(job, state);
    const { format, config, previousId, arch } = state;
    const [entry] = await tx
        .select()
        .from(repoPublications)
        .where(
            and(
                eq(repoPublications.id, job.publicationId!),
                eq(repoPublications.channelId, a.channelId),
                eq(repoPublications.format, format),
                eq(repoPublications.state, "verified"),
            ),
        )
        .for("update");
    if (!entry?.validUntil || entry.validUntil <= now || entry.repoArch !== arch) {
        throw new Error("软件源快照尚未验证或已过期");
    }
    const [key] = await tx
        .select()
        .from(signingKeys)
        .where(
            and(
                eq(signingKeys.projectId, a.projectId),
                eq(signingKeys.usage, format === "apt" ? "apt_repo" : "rpm_repo"),
                eq(signingKeys.state, "active"),
                eq(signingKeys.keyId, entry.signingKeyId!),
            ),
        )
        .for("share");
    if (!key || !state.trust.fingerprints.includes(key.fingerprint.toUpperCase())) {
        throw new Error("软件源签名密钥已停用");
    }
    const activeRpmKeys =
        format === "rpm" && config.rpmRequirePackageSig
            ? await tx
                  .select({ fingerprint: signingKeys.fingerprint })
                  .from(signingKeys)
                  .where(
                      and(
                          eq(signingKeys.projectId, a.projectId),
                          eq(signingKeys.usage, "rpm_package"),
                          eq(signingKeys.state, "active"),
                      ),
                  )
                  .for("share")
            : [];
    const approved = await tx
        .select()
        .from(repoPackages)
        .where(
            and(
                eq(repoPackages.projectId, a.projectId),
                eq(repoPackages.state, "verified"),
                eq(repoPackages.format, format),
                inArray(repoPackages.id, job.packageIds),
                arch ? eq(repoPackages.repoArch, arch) : undefined,
            ),
        )
        .for("share");
    if (
        approved.length !== job.packageIds.length
        || (!approved.length && entry.source !== "withdrawal" && entry.source !== "renewal")
        || approved.some(
            (pkg) =>
                !pkg.packageName
                || !config.allowedPackageNames.includes(pkg.packageName)
                || (format === "rpm"
                    && config.rpmRequirePackageSig
                    && !activeRpmKeys.some(
                        (key) =>
                            state.trust.packageFingerprints.includes(key.fingerprint.toUpperCase())
                            && pkg.rpmSigFingerprints.some(
                                (fp) => fp.toUpperCase() === key.fingerprint.toUpperCase(),
                            ),
                    )),
        )
    ) {
        throw new Error("软件包状态或软件源策略发生变化");
    }
    const removed = state.packages
        .filter(({ pkg }) => !job.packageIds.includes(pkg.id))
        .map(({ pkg }) => pkg.id);
    const deleteAfterAt = new Date(now.getTime() + config.retentionDays * 86400000);
    if (removed.length) {
        await tx
            .update(channelRepoMemberships)
            .set({ removedAt: now })
            .where(
                and(
                    eq(channelRepoMemberships.channelId, a.channelId),
                    isNull(channelRepoMemberships.removedAt),
                    inArray(channelRepoMemberships.repoPackageId, removed),
                ),
            );
        const remaining = tx
            .select({ id: channelRepoMemberships.repoPackageId })
            .from(channelRepoMemberships)
            .where(isNull(channelRepoMemberships.removedAt));
        await tx
            .update(repoPackages)
            .set({ state: "retired", deleteAfterAt })
            .where(and(inArray(repoPackages.id, removed), notInArray(repoPackages.id, remaining)));
    }
    if (job.packageIds.length) {
        await tx
            .insert(channelRepoMemberships)
            .values(
                job.packageIds.map((repoPackageId) => ({
                    organizationId: a.orgId,
                    projectId: a.projectId,
                    channelId: a.channelId,
                    format,
                    repoPackageId,
                })),
            )
            .onConflictDoNothing();
    }
    if (previousId) {
        await tx
            .update(repoPublications)
            .set({ state: "superseded", deleteAfterAt })
            .where(eq(repoPublications.id, previousId));
    }
    await tx
        .update(repoPublications)
        .set({ publishedAt: now })
        .where(eq(repoPublications.id, entry.id));
    await tx
        .insert(channelRepoPointers)
        .values({
            channelId: a.channelId,
            format,
            repoArchKey: arch ?? "__all__",
            publicationId: entry.id,
        })
        .onConflictDoUpdate({
            target: [
                channelRepoPointers.channelId,
                channelRepoPointers.format,
                channelRepoPointers.repoArchKey,
            ],
            set: {
                publicationId: entry.id,
                updatedAt: now,
                revision: sql`${channelRepoPointers.revision} + 1`,
            },
        });
}

async function activateSparkle(tx: Tx, a: Approval, job: DistributionJob, now: Date) {
    const [entry] = await tx
        .select()
        .from(sparklePublications)
        .where(
            and(
                eq(sparklePublications.id, job.publicationId!),
                eq(sparklePublications.releaseId, a.id),
                eq(sparklePublications.channelId, a.channelId),
                eq(sparklePublications.state, "verified"),
            ),
        )
        .for("update");
    if (!entry || entry.expiresAt <= now) {
        throw new Error("Appcast 尚未验证或已过期");
    }
    const state = await sparkleState(tx, a, entry.targetId, job.state === "active");
    checkCurrent(job, state);
    const { required } = state;
    if (!isDeepStrictEqual(entry.signaturePolicySnapshot.required, required)) {
        throw new Error("Appcast 签名策略与频道授权不匹配");
    }
    const keys = await tx
        .select()
        .from(signingKeys)
        .where(
            and(
                eq(signingKeys.projectId, a.projectId),
                eq(signingKeys.usage, "sparkle_feed"),
                eq(signingKeys.state, "active"),
                inArray(
                    signingKeys.keyId,
                    required.map((key) => key.keyId),
                ),
            ),
        )
        .for("share");
    if (keys.length !== 2) {
        throw new Error("Appcast 的签名密钥已停用");
    }
    await tx
        .update(sparklePublications)
        .set({ publishedAt: now })
        .where(eq(sparklePublications.id, entry.id));
    await tx
        .insert(channelSparklePointers)
        .values({
            channelId: a.channelId,
            targetId: entry.targetId,
            publicationId: entry.id,
        })
        .onConflictDoUpdate({
            target: [channelSparklePointers.channelId, channelSparklePointers.targetId],
            set: { publicationId: entry.id, updatedAt: now },
        });
}

async function activate(tx: Tx, a: Approval, job: DistributionJob) {
    const now = new Date();
    if (job.destination === "sparkle") {
        await activateSparkle(tx, a, job, now);
    } else if (job.destination !== "mirrors") {
        await activateRepo(tx, a, job, now);
    }
    await tx
        .update(distributionJobs)
        .set({
            state: "active",
            pendingPublicationId: null,
            pendingHash: null,
            retryAt: null,
            withdrawn: job.withdrawn,
            publicationId: job.publicationId,
            previousId: job.previousId,
            packageIds: job.packageIds,
            configHash: job.configHash,
            error: null,
        })
        .where(matches(job));
    await tx
        .update(channels)
        .set({ revision: sql`${channels.revision} + 1`, updatedAt: now })
        .where(eq(channels.id, a.channelId));
    await recordAudit(tx, {
        organizationId: a.orgId,
        actorUserId: null,
        action: "distribution.activated",
        targetType: "release",
        targetId: a.id,
        metadata: {
            projectId: a.projectId,
            channelId: a.channelId,
            destination: job.destination,
            arch: job.arch,
            publicationId: job.publicationId,
            previousId: job.previousId,
        },
    });
}

export async function invalidate(a: Approval) {
    const [row] = await getDb()
        .select({ orgSlug: organizations.slug, projectSlug: projects.slug })
        .from(projects)
        .innerJoin(organizations, eq(organizations.id, projects.organizationId))
        .where(eq(projects.id, a.projectId))
        .limit(1);
    await Promise.all([
        invalidateRepoCacheForProject(a.projectId, a.channelId),
        invalidateSparkleCacheForProject(a.projectId, a.channelId),
        ...(row
            ? [
                  invalidateChannelHeadCache({
                      orgSlug: row.orgSlug,
                      projectSlug: row.projectSlug,
                      channelSlug: a.channel,
                  }),
              ]
            : []),
    ]);
}

export async function activateDistribution(
    tx: Tx,
    plan: AutomationPlan,
    settings: AutomationSettings,
) {
    const a = parseApproval(plan.approval);
    const requests = destinations(a, settings);
    await tx.select().from(channels).where(eq(channels.id, a.channelId)).for("update");
    const jobs = await tx
        .select()
        .from(distributionJobs)
        .where(eq(distributionJobs.planId, a.id))
        .for("update");
    for (const request of requests) {
        const job = jobs.find(
            (row) => row.destination === request.destination && row.arch === request.arch,
        );
        if (request.destination === "mirrors") {
            await verifyIndexMirrors(tx, plan);
        }
        if (job?.state === "active") {
            continue;
        }
        if (job?.state !== "ready") {
            throw new Error("分发准备尚未完成");
        }
        await activate(tx, a, job);
    }
    const current = jobs.flatMap((j) => (j.publicationId ? [j.publicationId] : []));
    await tx
        .delete(channelSparklePointers)
        .where(
            and(
                eq(channelSparklePointers.channelId, a.channelId),
                notInArray(channelSparklePointers.publicationId, current),
            ),
        );
    const removed = await tx
        .delete(channelRepoPointers)
        .where(
            and(
                eq(channelRepoPointers.channelId, a.channelId),
                notInArray(channelRepoPointers.publicationId, current),
            ),
        )
        .returning();
    for (const pointer of removed) {
        const [config] = await tx
            .select()
            .from(projectRepoConfigs)
            .where(
                and(
                    eq(projectRepoConfigs.projectId, a.projectId),
                    eq(projectRepoConfigs.format, pointer.format),
                ),
            );
        const deleteAfterAt = new Date(Date.now() + (config?.retentionDays ?? 30) * 86400000);
        await tx
            .update(repoPublications)
            .set({ state: "superseded", deleteAfterAt })
            .where(eq(repoPublications.id, pointer.publicationId));
        const packageIds = tx
            .select({ id: repoPackages.id })
            .from(repoPackages)
            .where(
                and(
                    eq(repoPackages.projectId, a.projectId),
                    eq(repoPackages.format, pointer.format),
                    pointer.format === "rpm"
                        ? eq(repoPackages.repoArch, pointer.repoArchKey)
                        : undefined,
                ),
            );
        const old = await tx
            .update(channelRepoMemberships)
            .set({ removedAt: new Date() })
            .where(
                and(
                    eq(channelRepoMemberships.channelId, a.channelId),
                    eq(channelRepoMemberships.format, pointer.format),
                    isNull(channelRepoMemberships.removedAt),
                    inArray(channelRepoMemberships.repoPackageId, packageIds),
                ),
            )
            .returning({ id: channelRepoMemberships.repoPackageId });
        if (old.length) {
            const remaining = tx
                .select({ id: channelRepoMemberships.repoPackageId })
                .from(channelRepoMemberships)
                .where(isNull(channelRepoMemberships.removedAt));
            await tx
                .update(repoPackages)
                .set({ state: "retired", deleteAfterAt })
                .where(
                    and(
                        inArray(
                            repoPackages.id,
                            old.map((pkg) => pkg.id),
                        ),
                        notInArray(repoPackages.id, remaining),
                    ),
                );
        }
    }
}

export async function renewDistributions(onlyChanges = false) {
    const db = getDb();
    const rows = await db
        .select({
            job: distributionJobs,
            plan: automationPlans,
            paused: automationChannels.paused,
        })
        .from(distributionJobs)
        .innerJoin(automationPlans, eq(automationPlans.id, distributionJobs.planId))
        .innerJoin(automationChannels, eq(automationChannels.currentId, automationPlans.id))
        .leftJoin(repoPublications, eq(repoPublications.id, distributionJobs.publicationId))
        .leftJoin(sparklePublications, eq(sparklePublications.id, distributionJobs.publicationId))
        .where(
            and(
                eq(distributionJobs.state, "active"),
                sql`${distributionJobs.destination} <> 'mirrors'`,
                sql`(${distributionJobs.withdrawn} <> ${automationChannels.paused}
                OR (NOT ${onlyChanges} AND coalesce(${repoPublications.validUntil}, ${sparklePublications.expiresAt})
                < now() + interval '12 hours')
                OR (${sparklePublications.kind} IS NOT NULL
                    AND (${sparklePublications.kind} = 'pause') <> ${automationChannels.paused}))`,
            ),
        );
    for (const { job: active, plan, paused } of rows) {
        const a = parseApproval(plan.approval);
        const retryAt = new Date(Date.now() + 3 * 60000);
        const [job] = await db
            .update(distributionJobs)
            .set({ retryAt })
            .where(
                and(
                    matches(active),
                    eq(distributionJobs.state, "active"),
                    eq(distributionJobs.publicationId, active.publicationId!),
                    or(isNull(distributionJobs.retryAt), lte(distributionJobs.retryAt, new Date())),
                ),
            )
            .returning();
        if (!job) {
            continue;
        }
        const claimed = and(matches(job), eq(distributionJobs.retryAt, retryAt));
        try {
            const next =
                job.destination === "sparkle"
                    ? await prepareSparkle(a, job, await planFiles(a.id), true, paused)
                    : await prepareRepo(a, job, [], true, paused);
            await db.transaction(async (tx) => {
                const [config] = await tx
                    .select()
                    .from(automationChannels)
                    .where(eq(automationChannels.channelId, a.channelId))
                    .for("update");
                await tx.select().from(channels).where(eq(channels.id, a.channelId)).for("update");
                const [current] = await tx
                    .select()
                    .from(distributionJobs)
                    .where(claimed)
                    .for("update");
                if (
                    current?.pendingPublicationId !== next.publicationId
                    || next.previousId !== job.publicationId
                    || config?.currentId !== a.id
                    || config.paused !== paused
                ) {
                    throw new Error("当前软件源或 Appcast 已发生变更");
                }
                await activate(tx, a, { ...next, withdrawn: paused });
            });
            await invalidate(a);
        } catch (error) {
            await db
                .update(distributionJobs)
                .set({
                    error: paused === job.withdrawn ? "RENEWAL_PENDING" : "WITHDRAWAL_PENDING",
                    retryAt: new Date(Date.now() + 60000),
                })
                .where(claimed);
            getLogger().warn(
                { err: error, planId: plan.id, destination: job.destination },
                "failed to renew distribution",
            );
        }
    }
}
