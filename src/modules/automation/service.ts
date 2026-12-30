import { type Database, getDb } from "@/infrastructure/db";
import {
    type AutomationChannel,
    automationChannels as configs,
    automationFiles,
    automationHistory,
    type AutomationPlan,
    automationPlans as plans,
    buildProfiles,
    channels,
    type FollowUp,
    platformCounters,
    projects,
    projectTargets,
    releaseDrafts,
    releaseNotes,
    releases,
} from "@/infrastructure/db/schema";
import { ApiError } from "@/infrastructure/http/errors";
import { cleanupPendingObjects, releaseBuildFiles } from "@/infrastructure/storage/pending";
import { requireLockedProjectRole, bumpOrganizationPolicy } from "@/modules/access/service";
import { recordAudit } from "@/modules/audit/service";
import { CronExpressionParser } from "cron-parser";
import { and, desc, eq, inArray, isNull, max, notInArray, or, sql } from "drizzle-orm";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { approvalRevoked } from "./authorization";
import { currentDelegation, delegationInfo, projectPolicies } from "./delegations";
import { validateDistribution } from "./distribution";
import { draftMatch, staleDraft } from "./drafts";
import { getHead, getSourceVersion, GitHubError, isAhead } from "./github";
import { checkProfile } from "./profile";
import {
    type Approval,
    approvalSchema,
    type AutomationSettings,
    parseApproval,
    scheduledVersion,
    settingsSchema,
    sha256,
    targetSchema,
    translations,
    verifyApproval,
} from "./protocol";

export const missing = () => ApiError.notFound("AUTOMATION_NOT_FOUND", "未找到频道或发布任务");
export const conflict = (reason: string) => ApiError.conflict("AUTOMATION_CONFLICT", reason);
export const HOUR = 3600000;
export const openPlan = notInArray(plans.state, ["published", "failed", "cancelled"]);
export const draftSchema = z.strictObject({
    version: approvalSchema.shape.version,
    versionCode: approvalSchema.shape.versionCode.optional(),
    changes: approvalSchema.shape.changes,
    translations: translations.optional(),
    id: z.uuid().optional(),
    draftRevision: z.int().positive().optional(),
    commit: approvalSchema.shape.commit.optional(),
});

type Reader = Pick<Database, "select">;
type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

export function nextCheck(schedule: AutomationSettings["schedule"], at = new Date()) {
    if (!schedule) {
        return null;
    }
    try {
        if (schedule.cron.trim().split(/\s+/).length !== 5) {
            throw new Error();
        }
        return CronExpressionParser.parse(schedule.cron, {
            tz: schedule.timezone,
            currentDate: at,
        })
            .next()
            .toDate();
    } catch {
        throw ApiError.badRequest("INVALID_CRON", "请检查五段 cron 表达式和时区");
    }
}

async function channelInfo(db: Reader, channelId: string, projectId?: string) {
    const [row] = await db
        .select({
            orgId: channels.organizationId,
            projectId: channels.projectId,
            project: projects.slug,
            profile: buildProfiles.profile,
            channelId: channels.id,
            channel: channels.slug,
        })
        .from(channels)
        .innerJoin(projects, eq(projects.id, channels.projectId))
        .leftJoin(buildProfiles, eq(buildProfiles.projectId, channels.projectId))
        .where(
            and(
                eq(channels.id, channelId),
                projectId ? eq(channels.projectId, projectId) : undefined,
            ),
        );
    if (!row) {
        throw missing();
    }
    return row;
}

export async function targetsFor(db: Reader, projectId: string, settings: AutomationSettings) {
    const targets = await db
        .select()
        .from(projectTargets)
        .where(
            and(
                eq(projectTargets.projectId, projectId),
                eq(projectTargets.delivery, "direct"),
                inArray(projectTargets.id, settings.targetIds),
            ),
        )
        .orderBy(projectTargets.id);
    if (targets.length !== settings.targetIds.length) {
        throw conflict("频道目标与项目直接更新目标不匹配");
    }
    return targets;
}

function scope(a: Approval) {
    const { orgId, projectId, project, channelId, channel } = a;
    return { orgId, projectId, project, channelId, channel };
}

const channelBusy = sql<boolean>`exists (select 1 from ${plans} where ${plans.channelId} = ${channels.id} and ${openPlan})`;
const cancellable = sql<boolean>`${plans.state} not in ('published', 'releasing', 'cancelled')
    and ${plans.publishedAt} is null and ${plans.preparation} is null
    and jsonb_array_length(${plans.signatures}) < 2`;

export async function cancelPlan(tx: Tx, projectId: string, id: string) {
    const [cancelled] = await tx
        .update(plans)
        .set({
            state: "cancelled",
            scheduledCommit: sql`case when jsonb_array_length(${plans.signatures}) > 0 then ${plans.scheduledCommit} end`,
        })
        .where(and(eq(plans.id, id), cancellable))
        .returning({ reserved: sql<boolean>`jsonb_array_length(${plans.signatures}) > 0` });
    if (!cancelled) {
        throw conflict("当前发布任务无法取消");
    }
    await tx
        .update(releases)
        .set({ state: "failed", reserved: cancelled.reserved })
        .where(eq(releases.id, id));
    return cancelled.reserved ? [] : releaseBuildFiles(tx, projectId, id);
}

export async function hasChannelAutomation(channelId: string) {
    const [row] = await getDb()
        .select({ id: configs.channelId })
        .from(configs)
        .where(eq(configs.channelId, channelId))
        .limit(1);
    return !!row;
}

export function channelSettings(projectId: string, channelId?: string) {
    return getDb()
        .select({
            channelId: channels.id,
            channel: channels.slug,
            name: channels.name,
            settings: configs.settings,
            busy: channelBusy,
            disableBlocked: sql<boolean>`exists (select 1 from ${plans} where ${plans.channelId} = ${channels.id}
                and ${openPlan} and not (${cancellable}))`,
            revision: configs.revision,
            nextCheck: configs.nextCheck,
            lastError: configs.lastError,
            lastCommit: configs.lastCommit,
            orgId: channels.organizationId,
            project: projects.slug,
        })
        .from(channels)
        .innerJoin(projects, eq(projects.id, channels.projectId))
        .leftJoin(configs, eq(configs.channelId, channels.id))
        .where(
            and(
                eq(channels.projectId, projectId),
                channelId ? eq(channels.id, channelId) : undefined,
            ),
        )
        .orderBy(channels.slug);
}

export async function settingsFor(projectId: string) {
    const [rows, items, policies, delegation] = await Promise.all([
        channelSettings(projectId),
        releasePlans(projectId).limit(30),
        projectPolicies(getDb(), projectId),
        delegationInfo(projectId),
    ]);
    return { channels: rows, items, policies, delegation };
}

export function releasePlans(projectId: string, filter?: { channelId?: string; id?: string }) {
    return getDb()
        .select({
            id: plans.id,
            channelId: plans.channelId,
            state: plans.state,
            version: releases.version,
            versionCode: releases.versionCode,
            versionCommit: releases.versionCommit,
            runId: plans.runId,
            buildNumber: plans.buildNumber,
            pastRuns: plans.pastRuns,
            paused: configs.paused,
            githubPublishedAt: plans.githubPublishedAt,
            followUps: sql<
                Omit<FollowUp, "inputs">[]
            >`coalesce((select jsonb_agg(item - 'inputs' order by ord)
                from jsonb_array_elements(${plans.followUps}) with ordinality as task(item,ord)), '[]'::jsonb)`,
            followUpAt: plans.followUpAt,
            destinations: sql<
                string[]
            >`array(select jsonb_array_elements_text(coalesce(${plans.approval}::jsonb->'repositories','[]'::jsonb)))`,
            sparkle: sql<boolean>`coalesce((${plans.approval}::jsonb->>'sparkle')::boolean,false)`,
            mirrors: sql<boolean>`coalesce((${plans.approval}::jsonb->>'mirrors')::boolean,false)`,
            github: sql<boolean>`(${plans.approval}::jsonb ->> 'publishGithub')::boolean`,
            commit: sql<string>`${plans.approval}::jsonb ->> 'commit'`,
            operation: sql<string | null>`${plans.head}::jsonb ->> 'operation'`,
            activating: sql<boolean>`${plans.preparation} is not null and ${plans.publishedAt} is null`,
            signatureCount: sql<number>`jsonb_array_length(${plans.signatures})`,
            fileCount: sql<number>`(select count(*)::int from ${automationFiles} where ${automationFiles.planId} = ${plans.id})`,
            dispatched: sql<boolean>`${plans.runId} is not null`,
            channelName: channels.name,
            retryable: sql<boolean>`${plans.state} = 'failed' and ${plans.revision} = ${configs.revision}
                and ${plans.error} is distinct from ${approvalRevoked}
                and (${plans.scheduledCommit} is not null or ${releases.versionCommit} is null)
                and not exists (select 1 from automation_plans newer
                    where newer.id = ${configs.currentId} and newer.created_at > ${plans.createdAt})
                and (${plans.head} is null or (
                    (${plans.head}::jsonb->>'expiresAt')::timestamptz > now()
                    and (${plans.head}::jsonb->>'operation' = 'prepare'
                        or (${plans.head}::jsonb->>'sequence')::int = ${configs.sequence})))
                and (case
                    when ${plans.publishedAt} is not null then ${configs.currentId} is not distinct from ${plans.id}
                        and (convert_from(decode(${configs.signedHead}->>'payload', 'base64'), 'utf8')::jsonb->>'expiresAt')::timestamptz > now()
                    when ${plans.preparation} is not null and jsonb_array_length(${plans.signatures}) < 2 then
                        (convert_from(decode(${plans.preparation}->>'payload', 'base64'), 'utf8')::jsonb->>'expiresAt')::timestamptz > now()
                    else jsonb_array_length(${plans.signatures}) = 2 or (${plans.approval}::jsonb->>'expiresAt')::timestamptz > now()
                end)`,
            prepared: sql<boolean>`${plans.head} is not null`,
            current: sql<boolean>`${configs.currentId} is not distinct from ${plans.id}`,
            repository: sql<string>`${plans.approval}::jsonb ->> 'repository'`,
            error: plans.error,
            createdAt: plans.createdAt,
            publishedAt: plans.publishedAt,
        })
        .from(plans)
        .innerJoin(releases, eq(releases.id, plans.id))
        .innerJoin(configs, eq(configs.channelId, plans.channelId))
        .innerJoin(channels, eq(channels.id, plans.channelId))
        .where(
            and(
                eq(releases.projectId, projectId),
                filter?.channelId ? eq(plans.channelId, filter.channelId) : undefined,
                filter?.id ? eq(plans.id, filter.id) : undefined,
            ),
        )
        .orderBy(desc(plans.createdAt));
}

export async function publicationHistory(projectId: string, id: string) {
    return getDb()
        .select({
            id: automationHistory.id,
            state: automationHistory.state,
            buildNumber: automationHistory.buildNumber,
            runId: automationHistory.runId,
            error: automationHistory.error,
            recordedAt: automationHistory.recordedAt,
            operation: sql<string | null>`${automationHistory.head}::jsonb ->> 'operation'`,
            signatureCount: sql<number>`jsonb_array_length(${automationHistory.signatures})`,
        })
        .from(automationHistory)
        .innerJoin(releases, eq(releases.id, automationHistory.planId))
        .where(and(eq(releases.projectId, projectId), eq(automationHistory.planId, id)))
        .orderBy(desc(automationHistory.recordedAt))
        .limit(100);
}

export async function publicationFiles(projectId: string, id: string) {
    return getDb()
        .select({
            name: automationFiles.name,
            size: automationFiles.size,
            targetId: automationFiles.targetId,
            objectKey: automationFiles.objectKey,
            sha256: sql<string>`${automationFiles.metadata}::jsonb->>'sha256'`,
        })
        .from(automationFiles)
        .innerJoin(releases, eq(releases.id, automationFiles.planId))
        .where(and(eq(releases.projectId, projectId), eq(releases.id, id)))
        .orderBy(automationFiles.name);
}

export async function currentUpdates(projectId: string) {
    return getDb()
        .select({
            channelId: configs.channelId,
            releaseId: releases.id,
            paused: configs.paused,
            version: releases.version,
            publishedAt: plans.publishedAt,
        })
        .from(configs)
        .innerJoin(
            plans,
            and(eq(plans.id, configs.currentId), eq(plans.channelId, configs.channelId)),
        )
        .innerJoin(releases, eq(releases.id, plans.id))
        .where(eq(releases.projectId, projectId));
}

export async function publicationChannels(projectId: string) {
    return getDb()
        .select({
            id: channels.id,
            name: channels.name,
            busy: channelBusy,
            enabled: sql<boolean>`(${configs.settings} ->> 'enabled')::boolean`,
            scheduled: sql<boolean>`(${configs.settings} -> 'schedule' ->> 'cron') is not null`,
            repository: sql<string>`${configs.settings} ->> 'repository'`,
            ref: sql<string>`${configs.settings} ->> 'ref'`,
            lastError: configs.lastError,
            nextCheck: configs.nextCheck,
        })
        .from(configs)
        .innerJoin(channels, eq(channels.id, configs.channelId))
        .where(eq(channels.projectId, projectId));
}

async function checkHistory(settings: AutomationSettings, previous: string, current: string) {
    if (previous === current) {
        return;
    }
    try {
        if (await isAhead(settings, previous, current)) {
            return;
        }
    } catch (error) {
        if (!(error instanceof GitHubError && error.status === 404)) {
            throw error;
        }
    }
    throw ApiError.conflict(
        "BUILD_HISTORY_DIVERGED",
        "分支缺少该频道上一次发布的提交，请保留历史或使用新频道",
    );
}

function sourceVersion(settings: AutomationSettings) {
    const schedule = settings.schedule;
    return (
        schedule && [
            schedule.versionFile,
            schedule.basePointer,
            schedule.codePointer,
            schedule.suffix,
        ]
    );
}

function changedSource(previous: AutomationSettings, input: AutomationSettings) {
    return (
        previous.repositoryId !== input.repositoryId
        || previous.repository !== input.repository
        || previous.ref !== input.ref
        || previous.workflow !== input.workflow
        || !!previous.github !== !!input.github
        || !isDeepStrictEqual(sourceVersion(previous), sourceVersion(input))
        || !isDeepStrictEqual(
            previous.reusableWorkflows.toSorted(),
            input.reusableWorkflows.toSorted(),
        )
    );
}

function changedPolicy(previous: AutomationSettings, next: AutomationSettings) {
    return (
        changedSource(previous, next)
        || !isDeepStrictEqual(previous.targetIds.toSorted(), next.targetIds.toSorted())
        || !isDeepStrictEqual(previous.approvalKeys.toSorted(), next.approvalKeys.toSorted())
        || !isDeepStrictEqual(
            (previous.repositories ?? []).toSorted(),
            (next.repositories ?? []).toSorted(),
        )
        || previous.lifetimeHours !== next.lifetimeHours
        || previous.renewHours !== next.renewHours
        || !!previous.sparkle !== !!next.sparkle
        || !!previous.mirrors !== !!next.mirrors
    );
}

export function servingConfig(config: AutomationChannel) {
    const live = config.liveSettings;
    if (
        !live
        || (live.epoch === config.settings.epoch
            && live.policyVersion === config.settings.policyVersion)
    ) {
        return config;
    }
    return { ...config, settings: { ...live, enabled: config.settings.enabled } };
}

export function headDeadline(config: AutomationChannel) {
    if (!config.signedHead) {
        return Number.POSITIVE_INFINITY;
    }
    return Date.parse(
        JSON.parse(Buffer.from(config.signedHead.payload, "base64").toString()).expiresAt,
    );
}

export function headExpired(config: AutomationChannel) {
    return headDeadline(config) <= Date.now();
}

export async function configure(
    projectId: string,
    channelId: string,
    raw: unknown,
    userId: string,
) {
    const input = settingsSchema.parse(raw);
    const check = nextCheck(input.schedule);
    if (input.enabled) {
        await validateDistribution(projectId, input);
    }
    let verifiedCommit: string | undefined;
    if (input.enabled && input.schedule) {
        const [prior] = await getDb()
            .select({ settings: configs.settings, lastCommit: configs.lastCommit })
            .from(configs)
            .innerJoin(channels, eq(channels.id, configs.channelId))
            .where(and(eq(configs.channelId, channelId), eq(channels.projectId, projectId)));
        if (
            prior?.lastCommit
            && (changedSource(prior.settings, input) || !prior.settings.enabled)
        ) {
            const { profile, channel } = await channelInfo(getDb(), channelId, projectId);
            if (!profile) {
                throw ApiError.conflict("BUILD_SOURCE_REQUIRED", "请先关联代码仓库");
            }
            checkProfile(profile, channel, input);
            await checkHistory(input, prior.lastCommit, await getHead(input));
            verifiedCommit = prior.lastCommit;
        }
    }
    const pending = await getDb().transaction(async (tx) => {
        await requireLockedProjectRole(tx, userId, projectId, "owner", "update");
        let removed: { id: string }[] = [];
        await tx
            .select({ id: projects.id })
            .from(projects)
            .where(eq(projects.id, projectId))
            .for("update");
        const { profile, ...info } = await channelInfo(tx, channelId, projectId);
        if (!profile && input.enabled) {
            throw ApiError.conflict("BUILD_SOURCE_REQUIRED", "请先关联代码仓库");
        }
        if (profile) {
            input.baseline = profile.baseline;
            if (input.enabled) {
                checkProfile(profile, info.channel, input);
            }
        }
        const targets = await targetsFor(tx, projectId, input);
        if (
            input.enabled
            && ((input.repositories?.length && !targets.some((t) => t.platform === "linux"))
                || (input.sparkle && !targets.some((t) => t.platform === "macos")))
        ) {
            throw conflict("分发设置缺少对应平台的更新目标");
        }
        const others = await tx
            .select({
                id: configs.channelId,
                settings: configs.settings,
                live: configs.liveSettings,
            })
            .from(configs)
            .innerJoin(channels, eq(channels.id, configs.channelId))
            .where(eq(channels.projectId, projectId));
        if (
            others.some(
                (c) =>
                    c.id !== channelId
                    && [c.settings, c.live].some(
                        (s) =>
                            s
                            && (s.keys.some((k) => input.keys.some((p) => p.keyid === k.keyid))
                                || s.signerTokenHashes.some((h) =>
                                    input.signerTokenHashes.includes(h),
                                )),
                    ),
            )
        ) {
            throw conflict("不同频道不能共用签名密钥或签名端令牌");
        }
        const [old] = await tx
            .select()
            .from(configs)
            .where(eq(configs.channelId, channelId))
            .for("update");
        if (old) {
            if (
                old.lastCommit
                && input.enabled
                && input.schedule
                && (changedSource(old.settings, input) || !old.settings.enabled)
                && verifiedCommit !== old.lastCommit
            ) {
                throw conflict("已发布版本发生变化，请刷新后重试");
            }
            if (
                old.lastCommit
                && changedPolicy(old.settings, input)
                && input.epoch === old.settings.epoch
                && input.policyVersion <= old.settings.policyVersion
            ) {
                throw ApiError.conflict(
                    "BUILD_POLICY_UPDATE",
                    "签名策略已变更，请提高策略版本并更新签名服务配置",
                );
            }
            if (isDeepStrictEqual(input, old.settings)) {
                return removed;
            }
            const [active] = await tx
                .select({ id: plans.id })
                .from(plans)
                .where(and(eq(plans.channelId, channelId), openPlan))
                .for("update");
            if (active && input.enabled) {
                throw conflict("发布期间不能修改频道配置");
            }
            if (
                input.policyVersion < old.settings.policyVersion
                || input.epoch < old.settings.epoch
                || (input.epoch === old.settings.epoch
                    && input.keys.some((k) => !old.settings.keys.some((p) => p.keyid === k.keyid)))
            ) {
                throw conflict("更换密钥须提高密钥代次，不得回退策略版本");
            }
            await tx
                .update(configs)
                .set({
                    settings: input,
                    liveSettings:
                        old.currentId
                        && old.liveSettings?.epoch === input.epoch
                        && old.liveSettings.policyVersion === input.policyVersion
                            ? input
                            : old.liveSettings,
                    nextCheck: check,
                    lastError: headExpired(old) ? "HEAD_EXPIRED" : null,
                    updatedAt: new Date(),
                    revision: old.revision + 1,
                })
                .where(eq(configs.channelId, channelId));
            if (active) {
                removed = await cancelPlan(tx, projectId, active.id);
            }
        } else {
            await tx.insert(configs).values({ channelId, settings: input, nextCheck: check });
        }
        await bumpOrganizationPolicy(tx, info.orgId);
        await recordAudit(tx, {
            action: "automation.configure",
            actorUserId: userId,
            organizationId: info.orgId,
            targetId: channelId,
            targetType: "channel",
            metadata: {
                enabled: input.enabled,
                policyVersion: input.policyVersion,
                epoch: input.epoch,
            },
        });
        return removed;
    });
    await cleanupPendingObjects(pending);
}

export async function readConfig(channelId: string) {
    const [config] = await getDb().select().from(configs).where(eq(configs.channelId, channelId));
    if (!config?.settings.enabled) {
        throw missing();
    }
    return config;
}

async function manualVersionCode(db: Reader, projectId: string, floor = 0, requested?: number) {
    const [row] = await db
        .select({ code: max(releases.versionCode) })
        .from(releases)
        .where(and(eq(releases.projectId, projectId), isNull(releases.versionCommit)));
    const next = Math.max(row?.code ?? 0, floor) + 1;
    if (requested !== undefined && requested < next) {
        throw conflict("版本码必须高于仓库基线和项目已有版本码");
    }
    return requested ?? next;
}

async function expectedFields(db: Reader, config: AutomationChannel, projectId?: string) {
    const { profile, ...info } = await channelInfo(db, config.channelId, projectId);
    const settings = config.settings;
    if (!profile) {
        throw ApiError.conflict("BUILD_SOURCE_REQUIRED", "请先关联代码仓库");
    }
    checkProfile(profile, info.channel, settings);
    const targets = (await targetsFor(db, info.projectId, settings)).map(
        ({ platform, arch, packageFormat }) =>
            targetSchema.parse({
                platform,
                arch,
                packageFormat,
            }),
    );
    return {
        ...info,
        baselineCode: profile.baseline.code,
        repositoryId: settings.repositoryId,
        repository: settings.repository,
        ref: settings.ref,
        workflow: settings.workflow,
        policyVersion: settings.policyVersion,
        epoch: settings.epoch,
        publishGithub: !!settings.github,
        mode: settings.schedule ? "scheduled" : "manual",
        targets,
        repositories: settings.repositories,
        sparkle: settings.sparkle,
        mirrors: settings.mirrors,
    };
}

function validateVersion(settings: AutomationSettings, version: string) {
    if (!settings.versionRule || settings.versionRule === "custom") {
        return;
    }
    const pattern =
        settings.versionRule === "beta"
            ? /^(\d+)\.(\d+)\.(\d+)-beta\.(0|[1-9]\d*)$/
            : /^(\d+)\.(\d+)\.(\d+)$/;
    const match = pattern.exec(version);
    if (!match || match.slice(1, 4).some((v) => Number(v) > 65534 || String(Number(v)) !== v)) {
        throw conflict(
            settings.versionRule === "beta"
                ? "测试版格式应为 X.Y.Z-beta.N"
                : "正式版格式应为 X.Y.Z",
        );
    }
}

export async function activationPending(db: Reader, config: AutomationChannel) {
    const [plan] = await db
        .select({ id: plans.id })
        .from(plans)
        .where(
            and(
                eq(plans.channelId, config.channelId),
                eq(plans.revision, config.revision),
                eq(plans.state, "failed"),
                isNull(plans.publishedAt),
                sql`${plans.preparation} is not null and jsonb_array_length(${plans.signatures}) = 2
            and ${plans.head}::jsonb->>'operation' = 'publish'
            and (${plans.head}::jsonb->>'sequence')::int = ${config.sequence}
            and (${plans.head}::jsonb->>'expiresAt')::timestamptz > now()`,
            ),
        )
        .limit(1);
    return !!plan;
}

export async function requireActiveBaseline(
    db: Pick<Database, "select" | "selectDistinctOn">,
    a: Approval,
) {
    if (!a.baselineRelease) {
        return;
    }
    const [stable] = await db
        .select()
        .from(configs)
        .where(eq(configs.currentId, a.baselineRelease));
    const delegation = await currentDelegation(db, a.projectId, a.channelId);
    if (
        !stable?.signedHead
        || stable.paused
        || headExpired(stable)
        || (delegation && stable.delegationSha !== delegation.digest)
    ) {
        throw ApiError.conflict("BASELINE_ROTATING", "正式版授权正在切换，生效后会自动重试");
    }
}

export async function propose(
    config: AutomationChannel,
    draft?: z.infer<typeof draftSchema>,
    projectId?: string,
) {
    const db = getDb();
    const { baselineCode, ...fields } = await expectedFields(db, config, projectId);
    await validateDistribution(fields.projectId, config.settings);
    const delegation = await currentDelegation(db, fields.projectId, config.channelId);
    const { schedule } = config.settings;
    if (!!draft === !!schedule) {
        throw conflict("触发方式不符合频道策略");
    }
    if (draft) {
        validateVersion(config.settings, draft.version);
        if (config.settings.repositories?.length && config.currentId) {
            const [previous] = await db
                .select({ version: releases.version })
                .from(releases)
                .where(eq(releases.id, config.currentId));
            if (previous) {
                const parse = (version: string) =>
                    /^(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/
                        .exec(version)
                        ?.slice(1)
                        .map((v) => (v === undefined ? Infinity : Number(v)));
                const before = parse(previous.version);
                const after = parse(draft.version);
                const change =
                    before && after ? after.findIndex((value, i) => before[i] !== value) : -1;
                if (before && after && (change < 0 || after[change]! < before[change]!)) {
                    throw ApiError.conflict(
                        "REPOSITORY_VERSION_ORDER",
                        "启用软件源的频道必须递增版本号，请将回退内容打包为更高版本",
                    );
                }
            }
        }
    }
    const commit = await getHead(config.settings);
    if (
        draft
        && ((draft.commit && draft.commit !== commit) || !!draft.id !== !!draft.draftRevision)
    ) {
        throw conflict("构建来源或草稿已变更，请刷新后重试");
    }
    if (schedule && config.lastCommit) {
        if (config.lastCommit === commit) {
            return null;
        }
        await checkHistory(config.settings, config.lastCommit, commit);
    }
    let version: string;
    let versionCode: number;
    let baselineRelease: string | undefined;
    if (schedule) {
        const [stable] = await db
            .select({
                base: releases.version,
                code: releases.versionCode,
                id: plans.id,
                paused: configs.paused,
                signedHead: configs.signedHead,
                delegationSha: configs.delegationSha,
            })
            .from(plans)
            .innerJoin(releases, eq(releases.id, plans.id))
            .innerJoin(configs, eq(configs.currentId, plans.id))
            .where(
                and(
                    eq(releases.projectId, fields.projectId),
                    isNull(releases.versionCommit),
                    sql`${plans.approval}::jsonb ->> 'repositoryId' = ${String(fields.repositoryId)}`,
                    sql`${plans.channelId} <> ${config.channelId}`,
                    sql`${releases.version} ~ '^[0-9]+[.][0-9]+[.][0-9]+$'`,
                    sql`${plans.publishedAt} is not null`,
                ),
            )
            .orderBy(desc(releases.versionCode))
            .limit(1);
        if (
            stable
            && (stable.paused
                || !stable.signedHead
                || Date.parse(
                    JSON.parse(Buffer.from(stable.signedHead.payload, "base64").toString())
                        .expiresAt,
                ) <= Date.now())
        ) {
            throw conflict("当前正式版已暂停或签名失效，无法作为定时构建的版本基准");
        }
        if (stable && delegation && stable.delegationSha !== delegation.digest) {
            throw ApiError.conflict("BASELINE_ROTATING", "正式版授权正在切换，生效后会自动重试");
        }
        const source = stable ?? (await getSourceVersion(config.settings, commit, schedule));
        baselineRelease = stable?.id;
        ({ version, versionCode } = scheduledVersion(source, schedule.suffix, commit));
    } else {
        version = draft!.version;
        versionCode = await manualVersionCode(
            db,
            fields.projectId,
            baselineCode,
            draft!.versionCode,
        );
    }
    const now = Date.now();
    const [counter] = fields.sparkle
        ? await db
              .select()
              .from(platformCounters)
              .where(eq(platformCounters.projectId, fields.projectId))
        : [];
    const data = approvalSchema.parse({
        macBuildNumber: fields.sparkle
            ? (counter?.macBuild ?? Math.max(10000, baselineCode)) + 1
            : undefined,
        id: draft?.id ?? crypto.randomUUID(),
        draftRevision: draft?.draftRevision,
        translations: draft?.translations,
        baselineRelease,
        ...fields,
        commit,
        version,
        versionCode,
        changes: draft?.changes ?? `Commit ${commit}`,
        issuedAt: new Date(now).toISOString(),
        expiresAt: new Date(now + 2 * HOUR).toISOString(),
    });
    return JSON.stringify(data);
}

export const submitSchema = z.strictObject({
    approval: z.string().max(160000),
    approvalKey: z.base64().max(256),
    approvalSig: z.base64().max(160),
});

export async function enqueue(
    channelId: string,
    approval: string,
    request:
        | { projectId: string; userId: string; approvalKey: string; approvalSig: string }
        | {
              revision: number;
          },
) {
    const manual = "userId" in request ? request : undefined;
    const a = parseApproval(approval);
    if (
        JSON.stringify(a) !== approval
        || a.channelId !== channelId
        || Date.parse(a.issuedAt) > Date.now() + 30000
        || Date.parse(a.issuedAt) < Date.now() - 300_000
        || Date.parse(a.expiresAt) !== Date.parse(a.issuedAt) + 2 * HOUR
    ) {
        throw conflict("授权内容或时间不符");
    }
    const pending: { id: string }[] = [];
    const result = await getDb().transaction(async (tx) => {
        const access = manual
            ? await requireLockedProjectRole(tx, manual.userId, manual.projectId, "maintainer")
            : null;
        const [project] = await tx
            .select({ defaultLocale: projects.defaultLocale, locales: projects.supportedLocales })
            .from(projects)
            .where(eq(projects.id, manual?.projectId ?? a.projectId))
            .for("update");
        if (!project) {
            throw missing();
        }
        const [config] = await tx
            .select()
            .from(configs)
            .where(eq(configs.channelId, channelId))
            .for("update");
        if (!config?.settings.enabled) {
            throw missing();
        }
        const { baselineCode, ...fields } = await expectedFields(tx, config, manual?.projectId);
        if (
            !!config.settings.schedule === !!manual
            || ("revision" in request && request.revision !== config.revision)
            || JSON.stringify(approvalSchema.parse({ ...a, ...fields })) !== approval
        ) {
            throw conflict("计划与频道授权不符");
        }
        if (manual) {
            validateVersion(config.settings, a.version);
            if (
                a.baselineRelease
                || (a.translations
                    && ((a.translations[project.defaultLocale] ?? "") !== a.changes
                        || Object.keys(a.translations).some((l) => !project.locales.includes(l))))
            ) {
                throw conflict("请检查发布语言和默认说明");
            }
            verifyApproval(
                approval,
                manual.approvalKey,
                manual.approvalSig,
                config.settings.approvalKeys,
            );
        }
        const [duplicate] = await tx.select().from(plans).where(eq(plans.id, a.id));
        if (duplicate?.approval === approval) {
            return a.id;
        }
        if (!manual && (await activationPending(tx, config))) {
            return null;
        }
        if (a.baselineRelease) {
            await requireActiveBaseline(tx, a);
        }
        if (fields.sparkle) {
            const [counter] = await tx
                .select()
                .from(platformCounters)
                .where(eq(platformCounters.projectId, a.projectId));
            const macBuild = (counter?.macBuild ?? Math.max(10000, baselineCode)) + 1;
            if (a.macBuildNumber !== macBuild) {
                throw conflict("构建号已变化，请重新发布");
            }
            await tx
                .insert(platformCounters)
                .values({ projectId: a.projectId, macBuild })
                .onConflictDoUpdate({ target: platformCounters.projectId, set: { macBuild } });
        } else if (a.macBuildNumber !== undefined) {
            throw conflict("未启用原生更新");
        }
        if (
            !manual
            && (
                await tx
                    .select()
                    .from(plans)
                    .where(and(eq(plans.channelId, channelId), eq(plans.scheduledCommit, a.commit)))
            ).length
        ) {
            return null;
        }
        if (
            (
                await tx
                    .select()
                    .from(plans)
                    .where(and(eq(plans.channelId, channelId), openPlan))
            ).length
        ) {
            throw conflict("该频道有进行中的发布");
        }
        if (manual) {
            await manualVersionCode(tx, a.projectId, baselineCode, a.versionCode);
        }
        if (a.draftRevision) {
            const consumed = await tx
                .delete(releaseDrafts)
                .where(draftMatch(a.projectId, a.id, a.draftRevision))
                .returning();
            if (!consumed.length) {
                throw staleDraft();
            }
        } else if (
            (await tx.select().from(releaseDrafts).where(eq(releaseDrafts.id, a.id))).length
        ) {
            throw staleDraft();
        }
        if (manual) {
            const expired = await tx
                .select({ id: plans.id })
                .from(plans)
                .innerJoin(releases, eq(plans.id, releases.id))
                .where(
                    and(
                        eq(releases.projectId, a.projectId),
                        eq(releases.version, a.version),
                        eq(releases.state, "failed"),
                        eq(releases.reserved, true),
                        eq(plans.state, "failed"),
                        isNull(plans.publishedAt),
                        isNull(plans.preparation),
                        sql`jsonb_array_length(${plans.signatures}) = 0`,
                        or(
                            eq(plans.error, approvalRevoked),
                            sql`(${plans.approval}::jsonb->>'expiresAt')::timestamptz <= now()`,
                        ),
                    ),
                )
                .for("update");
            for (const { id } of expired) {
                await tx.update(releases).set({ reserved: false }).where(eq(releases.id, id));
                pending.push(...(await releaseBuildFiles(tx, a.projectId, id)));
            }
        }
        const inserted = await tx
            .insert(releases)
            .values({
                id: a.id,
                organizationId: a.orgId,
                projectId: a.projectId,
                state: "processing",
                versionCode: a.versionCode,
                versionCommit: manual ? null : a.commit,
                version: a.version,
                notes: a.changes,
                createdBy: manual?.userId,
            })
            .onConflictDoNothing()
            .returning({ id: releases.id });
        if (!inserted.length) {
            throw conflict("版本或版本码已存在");
        }
        const notes = Object.entries(
            a.translations ?? { [project.defaultLocale]: a.changes },
        ).filter(([, v]) => v.trim());
        if (notes.length) {
            await tx.insert(releaseNotes).values(
                notes.map(([locale, notesMarkdown]) => ({
                    releaseId: a.id,
                    locale,
                    notesMarkdown,
                    updatedBy: manual?.userId,
                })),
            );
        }
        await tx.insert(plans).values({
            id: a.id,
            channelId,
            revision: config.revision,
            state: "queued",
            approval,
            approvedBy: manual?.userId,
            approvedAccessVersion: access?.accessVersion,
            approvedPolicyVersion: access?.policyVersion,
            approvalKey: manual?.approvalKey,
            approvalSig: manual?.approvalSig,
            scheduledCommit: manual ? null : a.commit,
        });
        await recordAudit(tx, {
            organizationId: a.orgId,
            actorUserId: manual?.userId,
            action: "automation.queued",
            targetId: a.id,
            targetType: "release",
            metadata: { channelId, commit: a.commit, version: a.version, mode: a.mode },
        });
        return a.id;
    });
    await cleanupPendingObjects(pending);
    return result;
}

export function headBytes(plan: AutomationPlan, config: AutomationChannel, at: number) {
    if (!plan.indexBytes || !plan.indexSha) {
        throw missing();
    }
    const a = parseApproval(plan.approval);
    return JSON.stringify({
        ...scope(a),
        epoch: a.epoch,
        policyVersion: a.policyVersion,
        sequence: config.sequence + 1,
        operation: plan.publishedAt
            ? config.paused
                ? "pause"
                : "renew"
            : !plan.preparation
                && (a.publishGithub || a.repositories?.length || a.sparkle || a.mirrors)
              ? "prepare"
              : "publish",
        releaseId: plan.id,
        authorizationSha256: sha256(plan.approval),
        issuedAt: new Date(at).toISOString(),
        expiresAt: new Date(at + config.settings.lifetimeHours * HOUR).toISOString(),
        index: { sha256: plan.indexSha, bytes: Buffer.byteLength(plan.indexBytes) },
    });
}
