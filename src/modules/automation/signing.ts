import { type Database, getDb } from "@/infrastructure/db";
import {
    type AutomationChannel,
    automationChannels as configs,
    automationFiles as files,
    type AutomationPlan,
    automationPlans as plans,
    distributionJobs,
    releases,
    unsignedNightlyReceipts,
} from "@/infrastructure/db/schema";
import { ApiError } from "@/infrastructure/http/errors";
import { getPublicBaseUrl } from "@/infrastructure/storage/s3";
import { recordAudit } from "@/modules/audit/service";
import { and, asc, eq } from "drizzle-orm";
import { timingSafeEqual } from "node:crypto";
import { requirePlanApproval } from "./authorization";
import { currentDelegation } from "./delegations";
import {
    fileSchema,
    headType,
    parseApproval,
    sha256,
    type Signature,
    targetKey,
    verifyHead,
} from "./protocol";
import {
    activationPending,
    conflict,
    headBytes,
    headDeadline,
    headExpired,
    HOUR,
    missing,
    openPlan,
    requireActiveBaseline,
    servingConfig,
} from "./service";

async function lockPendingApproval(tx: Pick<Database, "select">, id: string) {
    const [row] = await tx
        .select({ plan: plans, config: configs })
        .from(plans)
        .innerJoin(configs, eq(plans.channelId, configs.channelId))
        .where(eq(plans.id, id));
    if (row) {
        await requirePlanApproval(row.plan, row.config, tx);
    }
}

export async function planFiles(id: string) {
    return (
        await getDb()
            .select()
            .from(files)
            .where(and(eq(files.planId, id), eq(files.derived, false)))
            .orderBy(asc(files.name))
    ).map((f) => ({
        ...f,
        meta: fileSchema.parse(JSON.parse(f.metadata)),
    }));
}

export async function prepareHead(plan: AutomationPlan, mirrors: Record<string, string[]> = {}) {
    const a = parseApproval(plan.approval);
    const saved = await planFiles(plan.id);
    const required = new Set(a.targets.map(targetKey));
    const cdn = getPublicBaseUrl();
    if (!cdn || !/^https:\/\//.test(cdn)) {
        throw conflict("需要配置 HTTPS 下载地址");
    }
    if (
        saved.length > 128
        || (a.publishGithub
            ? !saved.some((f) => f.meta.publish)
            : saved.some((f) => f.meta.publish && !f.meta.installerFor))
    ) {
        throw conflict("文件数量或 GitHub 附件不符合计划");
    }
    const archives = new Set(saved.filter((f) => f.meta.sparkle).map((f) => f.meta.name));
    if (
        saved.some(
            ({ meta }) => meta.installerFor && (!a.sparkle || !archives.has(meta.installerFor)),
        )
    ) {
        throw conflict("手动安装包缺少对应的 Sparkle 更新文件");
    }
    for (const target of a.targets) {
        if (target.platform === "linux") {
            for (const format of a.repositories ?? []) {
                if (
                    saved.filter((f) => f.meta.repository === format && f.meta.arch === target.arch)
                        .length !== 1
                ) {
                    throw conflict("未收齐软件源安装包");
                }
            }
        }
        if (
            target.platform === "macos"
            && a.sparkle
            && !saved.some(
                (f) =>
                    f.meta.sparkle
                    && f.meta.target
                    && targetKey(f.meta.target) === targetKey(target),
            )
        ) {
            throw conflict("未收齐 Sparkle 安装包");
        }
    }
    const packages = a.repositories?.length
        ? await (await import("./repository-packages")).describeRepositoryPackages(a, saved)
        : [];
    const { generateDeltas, saveDeltas } = await import("./delta");
    const derived = await generateDeltas(a, saved, cdn);
    const targets = saved.flatMap(({ meta, objectKey }) => {
        if (!meta.target) {
            return [];
        }
        if (!required.delete(targetKey(meta.target))) {
            throw conflict("重复或未授权的更新目标");
        }
        return [
            {
                ...meta.target,
                patches: derived.has(meta.name) ? [derived.get(meta.name)!.patch] : undefined,
                repositoryPackages:
                    meta.target.platform === "linux" && packages.length
                        ? packages.filter((pkg) => pkg.arch === meta.target!.arch)
                        : undefined,
                repositories:
                    meta.target.platform === "linux" && a.repositories?.length
                        ? a.repositories
                        : undefined,
                name: meta.name,
                sha256: meta.sha256,
                bytes: meta.bytes,
                url: `${cdn}/${objectKey}`,
                mirrors: mirrors[meta.name]?.length ? mirrors[meta.name] : undefined,
            },
        ];
    });
    if (required.size) {
        throw conflict("未收齐本频道的全部更新文件");
    }
    const indexBytes = JSON.stringify({
        orgId: a.orgId,
        projectId: a.projectId,
        project: a.project,
        channelId: a.channelId,
        channel: a.channel,
        releaseId: a.id,
        repositoryId: a.repositoryId,
        commit: a.commit,
        version: a.version,
        versionCode: a.versionCode,
        changes: a.changes,
        targets,
        files: saved.map(({ meta, objectKey }) => {
            const {
                name,
                sha256,
                bytes,
                publish,
                repository,
                sparkle,
                arch,
                sparkleSignature,
                sparkleVersion,
            } = meta;
            return {
                name,
                sha256,
                bytes,
                publish,
                repository,
                sparkle,
                arch,
                sparkleSignature,
                sparkleVersion,
                installerFor: meta.installerFor,
                url: publish && name.endsWith(".dmg") ? `${cdn}/${objectKey}` : undefined,
            };
        }),
    });
    await getDb().transaction(async (tx) => {
        await lockPendingApproval(tx, plan.id);
        const [config] = await tx
            .select()
            .from(configs)
            .where(eq(configs.channelId, a.channelId))
            .for("update");
        const [locked] = await tx.select().from(plans).where(eq(plans.id, plan.id)).for("update");
        if (
            !config?.settings.enabled
            || !locked
            || locked.state !== "building"
            || locked.revision !== config.revision
            || locked.runId !== plan.runId
            || Date.parse(a.expiresAt) <= Date.now()
        ) {
            throw conflict("构建授权已失效");
        }
        await requireActiveBaseline(tx, a);
        const actual = await tx
            .select({ name: files.name })
            .from(files)
            .where(eq(files.planId, plan.id));
        if (actual.length !== saved.length) {
            throw conflict("文件集合已变更");
        }
        await saveDeltas(tx, plan.id, derived);
        const indexSha = sha256(indexBytes);
        const head = headBytes({ ...locked, indexSha, indexBytes }, config, Date.now());
        await tx
            .update(configs)
            .set({ sequence: config.sequence + 1 })
            .where(eq(configs.channelId, a.channelId));
        await tx
            .update(plans)
            .set({
                state: "signing",
                indexBytes,
                indexSha,
                head,
                signatures: [],
                error: null,
                attempts: 0,
                nextTick: new Date(Date.parse(a.expiresAt)),
            })
            .where(eq(plans.id, plan.id));
    });
}

export async function renewHead(channelId: string) {
    await getDb().transaction(async (tx) => {
        const [saved] = await tx
            .select()
            .from(configs)
            .where(eq(configs.channelId, channelId))
            .for("update");
        if (!saved) {
            return;
        }
        const config = servingConfig(saved);
        if (
            !config.settings.enabled
            || !config.currentId
            || !config.renewAt
            || config.renewAt > new Date()
        ) {
            return;
        }
        if (headExpired(config)) {
            await tx
                .update(configs)
                .set({ renewAt: null, lastError: "HEAD_EXPIRED" })
                .where(eq(configs.channelId, channelId));
            return;
        }
        if (
            (
                await tx
                    .select()
                    .from(plans)
                    .where(and(eq(plans.channelId, channelId), openPlan))
            ).length
        ) {
            return;
        }
        if (await activationPending(tx, config)) {
            return;
        }
        const [plan] = await tx
            .select()
            .from(plans)
            .where(eq(plans.id, config.currentId))
            .for("update");
        if (!plan?.publishedAt || !plan.head) {
            return;
        }
        if (plan.state !== "published") {
            throw conflict("上一次发布尚未完成，请先检查任务记录");
        }
        const a = parseApproval(plan.approval);
        if (
            a.policyVersion !== config.settings.policyVersion
            || a.epoch !== config.settings.epoch
        ) {
            throw conflict("策略已换代，需要重新发布");
        }
        const now = Date.now();
        await tx
            .update(plans)
            .set({
                state: "signing",
                revision: config.revision,
                head: headBytes(plan, config, now),
                signatures: [],
                nextTick: new Date(
                    Math.min(headDeadline(config), now + config.settings.lifetimeHours * HOUR),
                ),
            })
            .where(eq(plans.id, plan.id));
        await tx
            .update(configs)
            .set({ sequence: config.sequence + 1, renewAt: null })
            .where(eq(configs.channelId, channelId));
    });
}

export function signerId(config: AutomationChannel, token: string) {
    const index = config.settings.signerTokenHashes.findIndex((hash) =>
        timingSafeEqual(Buffer.from(sha256(token), "hex"), Buffer.from(hash, "hex")),
    );
    const key = config.settings.keys[index];
    if (token.length < 32 || !key) {
        throw ApiError.unauthorized();
    }
    return key.keyid;
}

const encode = (value: string) => Buffer.from(value).toString("base64url");

export async function packageSigningTask(config: AutomationChannel, id: string) {
    const [plan] = await getDb()
        .select()
        .from(plans)
        .where(and(eq(plans.channelId, config.channelId), eq(plans.id, id)));
    if (
        !config.settings.enabled
        || !plan
        || config.revision !== plan.revision
        || Date.parse(parseApproval(plan.approval).expiresAt) <= Date.now()
    ) {
        throw missing();
    }
    await requirePlanApproval(plan, config);
    if (plan.state === "dispatching") {
        return null;
    }
    if (plan.state !== "building" || !plan.runId) {
        throw missing();
    }
    return {
        id,
        runId: plan.runId,
        runAttempt: plan.runAttempt,
        approval: encode(plan.approval),
        approvalKey: plan.approvalKey,
        approvalSig: plan.approvalSig,
    };
}

export function signerConfig(config: AutomationChannel, headers: Headers) {
    const live = servingConfig(config);
    return live !== config
        && headers.get("x-signing-epoch") === String(live.settings.epoch)
        && headers.get("x-signing-policy") === String(live.settings.policyVersion)
        ? live
        : config;
}

export async function unsignedNightly(config: AutomationChannel, id: string) {
    if (!config.settings.schedule || config.currentId === id) {
        return null;
    }
    const [plan] = await getDb()
        .select({
            state: plans.state,
            head: plans.head,
            approval: plans.approval,
            signatures: plans.signatures,
            publishedAt: plans.publishedAt,
            preparation: plans.preparation,
            scheduledCommit: plans.scheduledCommit,
        })
        .from(plans)
        .where(and(eq(plans.channelId, config.channelId), eq(plans.id, id)));
    if (!plan) {
        const [receipt] = await getDb()
            .select({
                id: unsignedNightlyReceipts.id,
                digest: unsignedNightlyReceipts.digest,
                commit: unsignedNightlyReceipts.commit,
            })
            .from(unsignedNightlyReceipts)
            .where(
                and(
                    eq(unsignedNightlyReceipts.channelId, config.channelId),
                    eq(unsignedNightlyReceipts.id, id),
                ),
            );
        return receipt ?? null;
    }
    if (
        !plan.head
        || plan.preparation
        || plan.publishedAt
        || plan.scheduledCommit
        || plan.signatures.length
        || (plan.state !== "failed" && plan.state !== "cancelled")
    ) {
        return null;
    }
    const approval = parseApproval(plan.approval);
    if (approval.mode !== "scheduled" || Date.parse(approval.expiresAt) > Date.now()) {
        return null;
    }
    return { id, digest: sha256(plan.head), commit: approval.commit };
}

export async function signingTask(config: AutomationChannel, keyid: string) {
    const [plan] = await getDb()
        .select()
        .from(plans)
        .where(and(eq(plans.channelId, config.channelId), eq(plans.state, "signing")));
    if (
        !plan?.head
        || !plan.indexBytes
        || plan.revision !== config.revision
        || plan.signatures.some((s) => s.keyid === keyid)
        || plan.nextTick <= new Date()
    ) {
        return null;
    }
    await requirePlanApproval(plan, config);
    const { baselineRelease, epoch, policyVersion } = parseApproval(plan.approval);
    if (epoch !== config.settings.epoch || policyVersion !== config.settings.policyVersion) {
        return null;
    }
    let baseline;
    if (baselineRelease && !plan.publishedAt && !plan.preparation) {
        await requireActiveBaseline(getDb(), parseApproval(plan.approval));
        const [stable] = await getDb()
            .select({ head: configs.signedHead, indexBytes: plans.indexBytes })
            .from(plans)
            .innerJoin(configs, eq(configs.currentId, plans.id))
            .where(and(eq(plans.id, baselineRelease), eq(configs.paused, false)));
        if (!stable?.head || !stable.indexBytes) {
            throw conflict("正式版签名尚未就绪");
        }
        baseline = {
            head: stable.head,
            index: encode(stable.indexBytes),
        };
    }
    let deltaBase;
    if (
        !plan.publishedAt
        && !plan.preparation
        && config.signedHead
        && config.currentId
        && JSON.parse(plan.indexBytes).targets.some((t: { patches?: unknown }) => t.patches)
    ) {
        const [prior] = await getDb().select().from(plans).where(eq(plans.id, config.currentId));
        if (!prior?.indexBytes) {
            throw conflict("增量基线不存在");
        }
        deltaBase = { head: config.signedHead, index: encode(prior.indexBytes) };
    }
    return {
        currentHead:
            servingConfig(config) === config ? (config.signedHead ?? undefined) : undefined,
        deltaBase,
        baseline,
        preparation: plan.publishedAt ? undefined : (plan.preparation ?? undefined),
        id: plan.id,
        runId: plan.runId,
        runAttempt: plan.runAttempt,
        head: encode(plan.head),
        approval: encode(plan.approval),
        approvalKey: plan.approvalKey,
        approvalSig: plan.approvalSig,
        index: encode(plan.indexBytes),
        evidence:
            plan.publishedAt || plan.preparation
                ? []
                : (await planFiles(plan.id)).map((f) => ({
                      token: f.token,
                      metadata: encode(f.metadata),
                  })),
    };
}

export async function acceptSignature(
    channelId: string,
    planId: string,
    token: string,
    signature: Signature,
) {
    const activated = await getDb().transaction(async (tx) => {
        await lockPendingApproval(tx, planId);
        const [saved] = await tx
            .select()
            .from(configs)
            .where(eq(configs.channelId, channelId))
            .for("update");
        if (!saved?.settings.enabled) {
            throw ApiError.forbidden();
        }
        const config = saved.currentId === planId ? servingConfig(saved) : saved;
        if (signerId(config, token) !== signature.keyid) {
            throw ApiError.forbidden();
        }
        const [plan] = await tx
            .select()
            .from(plans)
            .where(and(eq(plans.channelId, channelId), eq(plans.id, planId)))
            .for("update");
        if (!plan?.head || plan.revision !== config.revision) {
            throw missing();
        }
        verifyHead(plan.head, signature, config.settings);
        if (plan.signatures.some((s) => s.keyid === signature.keyid)) {
            return;
        }
        if (plan.state !== "signing" || plan.nextTick <= new Date()) {
            throw conflict("签名请求已结束");
        }
        const a = parseApproval(plan.approval);
        const head = JSON.parse(plan.head);
        if (
            head.sequence !== config.sequence
            || head.releaseId !== plan.id
            || head.index.sha256 !== plan.indexSha
            || !plan.indexBytes
            || sha256(plan.indexBytes) !== plan.indexSha
            || head.authorizationSha256 !== sha256(plan.approval)
            || Date.parse(head.expiresAt) <= Date.now()
        ) {
            throw conflict("声明已经失效");
        }
        const signatures = [...plan.signatures, signature];
        await recordAudit(tx, {
            organizationId: a.orgId,
            action: "automation.signed",
            targetId: planId,
            targetType: "release",
            metadata: { channelId, keyid: signature.keyid, digest: sha256(plan.head) },
        });
        if (signatures.length === 1) {
            await tx.update(plans).set({ signatures }).where(eq(plans.id, planId));
            return;
        }
        if (
            signatures.length !== 2
            || config.settings.keys.some((k) => !signatures.some((s) => s.keyid === k.keyid))
        ) {
            throw ApiError.forbidden();
        }
        for (const sig of signatures) {
            verifyHead(plan.head, sig, config.settings);
        }
        if (head.operation === "prepare") {
            await tx
                .update(plans)
                .set({
                    signatures,
                    state: "releasing",
                    nextTick: new Date(),
                    attempts: 0,
                    error: null,
                })
                .where(eq(plans.id, plan.id));
            return;
        }
        const success = await makeCurrent(tx, config, { ...plan, signatures });
        return success && !plan.publishedAt ? a : null;
    });
    if (activated) {
        const { invalidate } = await import("./distribution-worker");
        await invalidate(activated);
    }
}

async function makeCurrent(
    tx: Parameters<Parameters<Database["transaction"]>[0]>[0],
    config: AutomationChannel,
    plan: AutomationPlan,
) {
    if (!plan.head || plan.signatures.length !== 2 || plan.revision !== config.revision) {
        throw conflict("发布授权已失效");
    }
    const head = JSON.parse(plan.head);
    const a = parseApproval(plan.approval);
    if (
        head.sequence !== config.sequence
        || Date.parse(head.expiresAt) <= Date.now()
        || head.releaseId !== plan.id
        || !plan.indexBytes
        || head.index.sha256 !== sha256(plan.indexBytes)
        || head.authorizationSha256 !== sha256(plan.approval)
        || config.settings.keys.some((key) => !plan.signatures.some((s) => s.keyid === key.keyid))
    ) {
        throw conflict("签名已过期");
    }
    for (const sig of plan.signatures) {
        verifyHead(plan.head, sig, config.settings);
    }
    if (!plan.publishedAt) {
        const { activateDistribution } = await import("./distribution-worker");
        try {
            await tx.transaction((nested) => activateDistribution(nested, plan, config.settings));
        } catch (error) {
            if (!plan.preparation) {
                throw error;
            }
            const reason =
                error instanceof Error ? error.message.slice(0, 512) : "ACTIVATION_FAILED";
            await tx
                .update(distributionJobs)
                .set({ state: "failed", publicationId: null, error: reason })
                .where(
                    and(eq(distributionJobs.planId, plan.id), eq(distributionJobs.state, "ready")),
                );
            await tx
                .update(plans)
                .set({ state: "failed", signatures: plan.signatures, error: "ACTIVATION_FAILED" })
                .where(eq(plans.id, plan.id));
            await tx.update(releases).set({ state: "failed" }).where(eq(releases.id, plan.id));
            return false;
        }
    }
    const signedHead = {
        payloadType: headType,
        payload: Buffer.from(plan.head).toString("base64"),
        signatures: plan.signatures,
    };
    await tx
        .update(configs)
        .set({
            currentId: plan.id,
            signedHead,
            liveSettings: config.settings,
            delegationSha: plan.publishedAt
                ? config.delegationSha
                : ((await currentDelegation(tx, a.projectId, plan.channelId))?.digest ?? null),
            paused: head.operation === "pause",
            lastCommit: a.commit,
            lastError: null,
            renewAt: new Date(Date.parse(head.expiresAt) - config.settings.renewHours * HOUR),
        })
        .where(eq(configs.channelId, plan.channelId));
    await tx
        .update(plans)
        .set({
            signatures: plan.signatures,
            state: "published",
            publishedAt: plan.publishedAt ?? new Date(),
            ...(!plan.publishedAt && config.settings.github?.followUps.length
                ? {
                      followUps: config.settings.github.followUps.map((task) => ({
                          ...task,
                          state: "waiting" as const,
                      })),
                      followUpAt: new Date(),
                  }
                : {}),
            nextTick: new Date(),
            attempts: 0,
            error: null,
        })
        .where(eq(plans.id, plan.id));
    if (!plan.publishedAt) {
        await tx.update(files).set({ token: "" }).where(eq(files.planId, plan.id));
        await tx.update(releases).set({ state: "ready" }).where(eq(releases.id, plan.id));
    }
    await recordAudit(tx, {
        organizationId: a.orgId,
        action: `automation.${head.operation}`,
        targetType: "release",
        targetId: plan.id,
        metadata: { channelId: plan.channelId, sequence: config.sequence },
    });
    return true;
}

export async function finishDistribution(p: AutomationPlan) {
    const activated = await getDb().transaction(async (tx) => {
        await lockPendingApproval(tx, p.id);
        const [c] = await tx
            .select()
            .from(configs)
            .where(eq(configs.channelId, p.channelId))
            .for("update");
        const [plan] = await tx.select().from(plans).where(eq(plans.id, p.id)).for("update");
        if (!c?.settings.enabled || plan?.state !== "releasing" || plan.head !== p.head) {
            throw conflict("分发任务已失效");
        }
        if (plan.preparation && plan.head && JSON.parse(plan.head).operation === "publish") {
            return makeCurrent(tx, c, plan);
        }
        if (
            !plan.head
            || JSON.parse(plan.head).operation !== "prepare"
            || plan.signatures.length !== 2
            || Date.parse(JSON.parse(plan.head).expiresAt) <= Date.now()
        ) {
            throw conflict("分发授权已过期");
        }
        for (const signature of plan.signatures) {
            verifyHead(plan.head, signature, c.settings);
        }
        const preparation = {
            payloadType: headType,
            payload: Buffer.from(plan.head).toString("base64"),
            signatures: plan.signatures,
        };
        const head = headBytes({ ...plan, preparation }, c, Date.now());
        await tx
            .update(configs)
            .set({ sequence: c.sequence + 1 })
            .where(eq(configs.channelId, c.channelId));
        await tx
            .update(plans)
            .set({
                preparation,
                head,
                state: "signing",
                error: null,
                attempts: 0,
                signatures: [],
                nextTick: new Date(JSON.parse(plan.head).expiresAt),
            })
            .where(eq(plans.id, plan.id));
    });
    if (activated) {
        const { invalidate } = await import("./distribution-worker");
        await invalidate(parseApproval(p.approval));
    }
}
