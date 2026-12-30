import { getDb, getPool } from "@/infrastructure/db";
import {
    automationChannels as configs,
    type AutomationPlan,
    automationPlans as plans,
    projects,
    releases,
} from "@/infrastructure/db/schema";
import { ApiError } from "@/infrastructure/http/errors";
import { getLogger } from "@/infrastructure/http/logger";
import { cleanupPendingObjects, releaseBuildFiles } from "@/infrastructure/storage/pending";
import { requireLockedProjectRole } from "@/modules/access/service";
import { recordAudit } from "@/modules/audit/service";
import { and, eq, inArray, lte, or, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import {
    checkReleaseAccess,
    dispatch,
    GitHubError,
    publishRelease,
    recoverDispatch,
    recoverFollowUp,
    runComplete,
} from "./github";
import { requirePlanApproval, approvalRevoked } from "./authorization";
import { parseApproval, sha256 } from "./protocol";
import {
    activationPending,
    cancelPlan,
    conflict,
    enqueue,
    headBytes,
    headDeadline,
    headExpired,
    HOUR,
    missing,
    nextCheck,
    openPlan,
    propose,
    readConfig,
    servingConfig,
} from "./service";
import { finishDistribution, planFiles, prepareHead, renewHead } from "./signing";

const after = (seconds: number) => new Date(Date.now() + 1000 * seconds);

function reason(e: unknown) {
    if (
        e instanceof ApiError
        && [
            "SIGNATURE_TIMEOUT",
            "BASELINE_ROTATING",
            approvalRevoked,
            "GRANT_REFRESH_REQUIRED",
        ].includes(e.code)
    ) {
        return e.code;
    }
    return e instanceof ApiError || e instanceof GitHubError
        ? e.message
        : "任务执行失败，请检查 worker 日志";
}

async function advance(p: AutomationPlan) {
    const db = getDb();
    const config = await readConfig(p.channelId);
    const settings = config.settings;
    const a = parseApproval(p.approval);
    const update = (patch: Partial<AutomationPlan>) =>
        db
            .update(plans)
            .set({ error: null, nextTick: after(15), ...patch })
            .where(
                and(
                    eq(plans.id, p.id),
                    eq(plans.state, p.state),
                    eq(plans.revision, config.revision),
                ),
            );
    if (config.revision !== p.revision) {
        throw conflict("频道设置已修改");
    }
    if (p.state !== "dispatching") {
        await requirePlanApproval(p, config);
    }
    if (p.state === "signing") {
        throw ApiError.conflict("SIGNATURE_TIMEOUT", "等待签名超时");
    }
    if (
        !p.publishedAt
        && !p.preparation
        && p.signatures.length !== 2
        && Date.parse(a.expiresAt) <= Date.now()
    ) {
        throw conflict("授权已过期，请重新发版");
    }
    switch (p.state) {
        case "queued": {
            if (a.publishGithub) {
                await checkReleaseAccess(settings);
            }
            const started = await db.transaction(async (tx) => {
                await requirePlanApproval(p, config, tx);
                return tx
                    .update(plans)
                    .set({ state: "dispatching", error: null, nextTick: after(90) })
                    .where(
                        and(
                            eq(plans.id, p.id),
                            eq(plans.state, "queued"),
                            eq(plans.revision, config.revision),
                        ),
                    )
                    .returning({ id: plans.id });
            });
            if (started.length === 0) {
                return;
            }
            const id = await dispatch(settings, a.workflow, {
                plan_id: p.id,
                expected_sha: a.commit,
                channel: a.channel,
                version: a.version,
                version_code: String(a.versionCode),
                plan_sha256: sha256(p.approval),
                build_spec: JSON.stringify({
                    attempt: p.buildNumber,
                    targets: a.targets,
                    github: a.publishGithub,
                    repositories: a.repositories ?? [],
                    sparkle: !!a.sparkle,
                    macBuildNumber: a.macBuildNumber,
                }),
            });
            await db
                .update(plans)
                .set({ state: "building", runId: id, nextTick: after(10), attempts: 0 })
                .where(and(eq(plans.id, p.id), eq(plans.state, "dispatching")));
            break;
        }
        case "dispatching": {
            const id = await recoverDispatch(settings, a, p.buildNumber);
            if (!id) {
                throw new Error("dispatch not found");
            }
            await update({ state: "building", runId: id, attempts: 0 });
            break;
        }
        case "building":
            if (!p.runId) {
                throw missing();
            }
            if (await runComplete(settings, p.runId, a.workflow, a.commit)) {
                const mirrors = a.mirrors
                    ? await (
                          await import("./distribution-worker")
                      ).prepareMirrorsForIndex(p, settings)
                    : {};
                if (!mirrors) {
                    await update({ nextTick: after(20), attempts: 0 });
                    return;
                }
                await prepareHead(p, mirrors);
            } else {
                await update({ nextTick: after(20), attempts: 0 });
            }
            break;
        case "releasing": {
            const { prepareDistribution } = await import("./distribution-worker");
            if (
                !p.head
                || p.signatures.length !== 2
                || Date.parse(JSON.parse(p.head).expiresAt) <= Date.now()
            ) {
                throw conflict("分发签名已失效");
            }
            if (settings.github && !p.externalId) {
                await publishRelease(
                    settings,
                    a,
                    null,
                    await planFiles(p.id),
                    async (externalId) => {
                        await update({ externalId });
                    },
                    true,
                );
                return;
            }
            if (!(await prepareDistribution(p, settings))) {
                await update({ attempts: 0 });
                return;
            }
            if (settings.github && !p.githubPublishedAt) {
                await requirePlanApproval(p, config);
                await publishRelease(
                    settings,
                    a,
                    p.externalId,
                    await planFiles(p.id),
                    async (externalId) => {
                        await update({ externalId });
                    },
                );
                await update({ githubPublishedAt: new Date(), attempts: 0, nextTick: new Date() });
                return;
            }
            await finishDistribution(p);
            break;
        }
    }
}

async function runFollowUps() {
    const db = getDb();
    const due = await db
        .select({
            plan: plans,
            current: configs.currentId,
            paused: configs.paused,
            enabled: sql<boolean>`(${configs.settings}->>'enabled')::boolean`,
        })
        .from(plans)
        .innerJoin(configs, eq(configs.channelId, plans.channelId))
        .where(lte(plans.followUpAt, new Date()))
        .orderBy(plans.followUpAt)
        .limit(20);
    for (const { plan, current, paused, enabled } of due) {
        const a = parseApproval(plan.approval);
        const tasks = plan.followUps;
        const task = tasks.find((item) => item.state === "waiting" || item.state === "running");
        const save = (at: Date | null) =>
            db.update(plans).set({ followUps: tasks, followUpAt: at }).where(eq(plans.id, plan.id));
        if (!task || !plan.publishedAt || !plan.githubPublishedAt) {
            await save(null);
            continue;
        }
        if (!enabled || paused || current !== plan.id) {
            for (const item of tasks) {
                if (item.state === "waiting" || item.state === "running") {
                    item.state = "skipped";
                }
            }
            await save(null);
            continue;
        }
        try {
            if (task.runId) {
                if (await runComplete(a, task.runId, task.workflow)) {
                    task.state = "completed";
                }
            } else if (task.request) {
                const run = await recoverFollowUp(a, task.workflow, task.request);
                if (!run) {
                    throw ApiError.unavailable(
                        "FOLLOW_UP_UNCONFIRMED",
                        "未找到已请求的发布后工作流",
                    );
                }
                task.runId = run;
            } else {
                await requirePlanApproval(plan, await readConfig(plan.channelId), undefined, true);
                task.request = randomUUID();
                task.state = "running";
                await save(after(90));
                try {
                    task.runId = await dispatch(a, task.workflow, {
                        ...task.inputs,
                        tag: `v${a.version}`,
                        apiv3_request: task.request,
                    });
                } catch (error) {
                    if (
                        error instanceof GitHubError
                        && [401, 403, 404, 422, 429].includes(error.status)
                    ) {
                        delete task.request;
                        task.state = "waiting";
                    }
                    throw error;
                }
            }
            delete task.error;
            task.failures = 0;
        } catch (error) {
            task.error = error instanceof ApiError ? error.code : reason(error);
            task.failures = (task.failures ?? 0) + 1;
            if (
                task.failures >= 7
                || (error instanceof ApiError && error.status < 500)
                || (error instanceof GitHubError && [401, 403, 404, 422].includes(error.status))
            ) {
                task.state = "failed";
            }
        }
        const next = tasks.find((item) => item.state === "waiting" || item.state === "running");
        await save(
            !next
                ? null
                : next !== task
                  ? new Date()
                  : after(Math.min(300, 15 * 2 ** (task.failures ?? 0))),
        );
    }
}

async function tick() {
    const db = getDb();
    const now = new Date();
    const due = await db
        .select()
        .from(configs)
        .where(or(lte(configs.nextCheck, now), lte(configs.renewAt, now)));
    for (const c of due) {
        if (!c.settings.enabled) {
            continue;
        }
        const renewing = !!(c.renewAt && c.renewAt <= now && c.currentId);
        try {
            const busy = await db
                .select()
                .from(plans)
                .where(and(eq(plans.channelId, c.channelId), openPlan));
            if (busy.length || (await activationPending(db, c))) {
                continue;
            }
            if (renewing) {
                await renewHead(c.channelId);
                continue;
            }
            if (c.nextCheck && c.nextCheck <= now && c.settings.schedule) {
                const approval = await propose(c);
                if (approval) {
                    await enqueue(c.channelId, approval, { revision: c.revision });
                }
                await db
                    .update(configs)
                    .set({
                        nextCheck: nextCheck(c.settings.schedule),
                        lastError: headExpired(c) ? "HEAD_EXPIRED" : null,
                    })
                    .where(
                        and(eq(configs.channelId, c.channelId), eq(configs.revision, c.revision)),
                    );
            }
        } catch (e) {
            await db
                .update(configs)
                .set({
                    lastError: reason(e),
                    nextCheck: renewing ? undefined : after(300),
                    renewAt: renewing ? after(300) : undefined,
                })
                .where(and(eq(configs.channelId, c.channelId), eq(configs.revision, c.revision)));
            getLogger().warn(
                { channelId: c.channelId, error: reason(e) },
                "release schedule failed",
            );
        }
    }
    const queued = await db
        .select()
        .from(plans)
        .where(and(openPlan, lte(plans.nextTick, new Date())))
        .orderBy(plans.nextTick)
        .limit(20);
    for (const p of queued) {
        try {
            await advance(p);
        } catch (e) {
            const terminal =
                p.attempts >= 6
                || (e instanceof ApiError && e.status < 500)
                || (e instanceof GitHubError && [401, 403, 422].includes(e.status));
            await db.transaction(async (tx) => {
                const updated = await tx
                    .update(plans)
                    .set({
                        state: terminal ? "failed" : undefined,
                        error: reason(e),
                        scheduledCommit:
                            terminal && !p.publishedAt && !p.preparation
                                ? sql`case when jsonb_array_length(${plans.signatures}) = 0 then null else ${plans.scheduledCommit} end`
                                : undefined,
                        nextTick: after(Math.min(300, 10 * 2 ** p.attempts)),
                        attempts: p.attempts + 1,
                    })
                    .where(
                        and(
                            eq(plans.id, p.id),
                            inArray(
                                plans.state,
                                p.state === "queued" ? ["queued", "dispatching"] : [p.state],
                            ),
                        ),
                    )
                    .returning({ id: plans.id });
                if (updated.length && terminal && p.publishedAt) {
                    await tx
                        .update(configs)
                        .set({ lastError: "HEAD_EXPIRED", renewAt: null })
                        .where(
                            and(
                                eq(configs.currentId, p.id),
                                sql`(convert_from(decode(${configs.signedHead}->>'payload', 'base64'), 'utf8')::jsonb->>'expiresAt')::timestamptz <= now()`,
                            ),
                        );
                }
                if (updated.length && e instanceof ApiError && e.code === approvalRevoked) {
                    await recordAudit(tx, {
                        organizationId: parseApproval(p.approval).orgId,
                        action: "automation.approval_revoked",
                        targetType: "release",
                        targetId: p.id,
                        metadata: {
                            stage: p.state,
                            approvedBy: p.approvedBy,
                            runId: p.runId,
                            externalId: p.externalId,
                        },
                    });
                }
                if (updated.length && terminal && !p.publishedAt) {
                    await tx.update(releases).set({ state: "failed" }).where(eq(releases.id, p.id));
                }
            });
            getLogger().warn(
                { planId: p.id, stage: p.state, error: reason(e) },
                "release step failed",
            );
        }
    }
}

export async function automationTick() {
    const pool = getPool();
    if (pool.options.max === 1) {
        throw new Error("Release automation requires database.worker.poolSize >= 2");
    }
    const session = await pool.connect();
    let discard = true;
    try {
        const { rows } = await session.query(
            "select pg_try_advisory_lock(16304234, 1) as acquired",
        );
        if (!rows[0].acquired) {
            discard = false;
            return;
        }
        try {
            const { renewDistributions } = await import("./distribution-worker");
            await renewDistributions(true);
            await tick();
            await runFollowUps();
        } finally {
            const result = await session.query(
                "select pg_advisory_unlock(16304234, 1) as released",
            );
            discard = !result.rows[0]?.released;
        }
    } finally {
        session.release(discard);
    }
}

export async function controlPlan(
    channelId: string,
    projectId: string,
    planId: string,
    command: "retry" | "cancel" | "pause" | "retry-follow-ups",
    userId: string,
) {
    const pending = await getDb().transaction(async (tx) => {
        await requireLockedProjectRole(tx, userId, projectId, "maintainer");
        let removed: { id: string }[] = [];
        if (command === "retry" || command === "cancel") {
            await tx
                .select({ id: projects.id })
                .from(projects)
                .where(eq(projects.id, projectId))
                .for("update");
        }
        const [saved] = await tx
            .select()
            .from(configs)
            .where(eq(configs.channelId, channelId))
            .for("update");
        const c = saved && command === "pause" ? servingConfig(saved) : saved;
        const [p] = await tx
            .select()
            .from(plans)
            .where(and(eq(plans.id, planId), eq(plans.channelId, channelId)))
            .for("update");
        if (!c || !p || parseApproval(p.approval).projectId !== projectId) {
            throw missing();
        }
        const a = parseApproval(p.approval);
        if (command === "retry-follow-ups") {
            if (
                p.followUpAt
                || !p.publishedAt
                || !p.githubPublishedAt
                || !c.settings.enabled
                || c.currentId !== p.id
                || c.paused
                || !p.followUps.some((task) => task.state === "failed")
            ) {
                throw conflict("当前版本没有可以重试的发布后工作流");
            }
            await tx
                .update(plans)
                .set({
                    followUps: p.followUps.map((task) => {
                        if (task.state !== "failed") {
                            return task;
                        }
                        const { workflow, inputs } = task;
                        return task.error === "BUILD_FAILED" || !task.request
                            ? { workflow, inputs, state: "waiting" as const }
                            : {
                                  workflow,
                                  inputs,
                                  request: task.request,
                                  runId: task.runId,
                                  state: "running" as const,
                              };
                    }),
                    followUpAt: new Date(),
                })
                .where(eq(plans.id, p.id));
        } else if (command === "pause") {
            const [active] = await tx
                .select()
                .from(plans)
                .where(and(eq(plans.channelId, channelId), openPlan));
            if (
                active
                || (await activationPending(tx, c))
                || !c.settings.enabled
                || c.paused
                || headExpired(c)
                || c.currentId !== p.id
                || p.state !== "published"
                || c.settings.epoch !== a.epoch
                || c.settings.policyVersion !== a.policyVersion
            ) {
                throw conflict("频道当前无法暂停推送");
            }
            await tx
                .update(plans)
                .set({
                    state: "signing",
                    revision: c.revision,
                    signatures: [],
                    head: headBytes(p, { ...c, paused: true }, Date.now()),
                    nextTick: new Date(
                        Math.min(headDeadline(c), Date.now() + c.settings.lifetimeHours * HOUR),
                    ),
                })
                .where(eq(plans.id, p.id));
            await tx
                .update(configs)
                .set({ sequence: c.sequence + 1, renewAt: null })
                .where(eq(configs.channelId, channelId));
        } else if (command === "cancel") {
            removed = await cancelPlan(tx, projectId, p.id);
        } else {
            if (
                p.state !== "failed"
                || p.error === approvalRevoked
                || p.revision !== c.revision
                || !c.settings.enabled
                || (p.publishedAt && c.currentId !== p.id)
                || (!p.publishedAt
                    && !p.preparation
                    && p.signatures.length !== 2
                    && Date.parse(a.expiresAt) <= Date.now())
            ) {
                throw conflict("该计划已经失效");
            }
            const [active] = await tx
                .select()
                .from(plans)
                .where(and(eq(plans.channelId, channelId), openPlan));
            if (active) {
                throw conflict("已有其他发布进行中");
            }
            if (a.mode === "scheduled" && !p.scheduledCommit) {
                throw conflict("该定时构建将在下一次检查时自动重试");
            }
            if (!p.publishedAt) {
                await tx.update(releases).set({ state: "processing" }).where(eq(releases.id, p.id));
            }
            if (c.currentId && c.currentId !== p.id) {
                const [current] = await tx.select().from(plans).where(eq(plans.id, c.currentId));
                if (current && current.createdAt > p.createdAt) {
                    throw conflict("该频道已有更新的版本");
                }
            }
            const rebuild = !p.head;
            if (rebuild) {
                removed = await releaseBuildFiles(tx, projectId, p.id);
            }
            const head = p.head && JSON.parse(p.head);
            const signing = !!head && p.signatures.length !== 2;
            const deadline = signing
                ? new Date(
                      p.publishedAt
                          ? head.expiresAt
                          : p.preparation
                            ? JSON.parse(Buffer.from(p.preparation.payload, "base64").toString())
                                  .expiresAt
                            : a.expiresAt,
                  )
                : new Date();
            if (
                (p.publishedAt && headExpired(c))
                || (signing && deadline.getTime() <= Date.now())
                || (head
                    && ((head.operation !== "prepare" && head.sequence !== c.sequence)
                        || Date.parse(head.expiresAt) <= Date.now()))
            ) {
                throw ApiError.conflict("SIGNATURE_EXPIRED", "签名序号或有效期已失效");
            }
            await tx
                .update(plans)
                .set({
                    state: rebuild ? "queued" : signing ? "signing" : "releasing",
                    runId: rebuild ? null : p.runId,
                    pastRuns: rebuild && p.runId ? [...p.pastRuns, p.runId] : p.pastRuns,
                    buildNumber: rebuild ? p.buildNumber + 1 : p.buildNumber,
                    nextTick: p.publishedAt
                        ? new Date(Math.min(headDeadline(c), deadline.getTime()))
                        : deadline,
                    error: null,
                    attempts: 0,
                })
                .where(eq(plans.id, p.id));
        }
        await recordAudit(tx, {
            organizationId: a.orgId,
            actorUserId: userId,
            action: `automation.${command}`,
            targetType: "release",
            targetId: planId,
        });
        return removed;
    });
    await cleanupPendingObjects(pending);
}
