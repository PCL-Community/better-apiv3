import { type Database, getDb } from "@/infrastructure/db";
import {
    type Job,
    jobAttempts,
    jobDispatches,
    jobs,
    objectMirrorStates,
} from "@/infrastructure/db/schema";
import type { JobKind, JobState } from "@/infrastructure/db/schema/enums";
import { getConfig } from "@/infrastructure/config";
import { ApiError } from "@/infrastructure/http/errors";
import { getMetrics } from "@/infrastructure/metrics";
import { requireLockedOrganizationRole } from "@/modules/access/service";
import { recordAudit } from "@/modules/audit/service";
import { and, eq, ne, sql } from "drizzle-orm";

import { publishJobUpdate } from "./events";

type JobTx = Parameters<Parameters<Database["transaction"]>[0]>[0];
type JobRequest = { projectId: string; jobId: string } & (
    | { userId: string; organizationId: string; requestId?: string | null }
    | { userId?: never; organizationId?: never; requestId?: never }
);

async function authorizeJob(tx: JobTx, input: JobRequest) {
    if (input.userId !== undefined) {
        await requireLockedOrganizationRole(tx, input.userId, input.organizationId, "editor");
    }
    const [job] = await tx
        .select()
        .from(jobs)
        .where(
            and(
                eq(jobs.projectId, input.projectId),
                eq(jobs.id, input.jobId),
                input.organizationId !== undefined
                    ? eq(jobs.organizationId, input.organizationId)
                    : undefined,
            ),
        )
        .for("update");
    if (!job) {
        throw ApiError.notFound("JOB_NOT_FOUND", "任务不存在");
    }
    return job;
}

async function logJobAction(
    tx: JobTx,
    input: JobRequest,
    job: Job,
    action: "job.retry" | "job.cancel",
) {
    await recordAudit(tx, {
        organizationId: job.organizationId,
        actorUserId: input.userId,
        action,
        targetType: "job",
        targetId: job.id,
        metadata: { projectId: job.projectId, kind: job.kind, revision: job.revision },
        requestId: input.requestId,
    });
}

export async function lockJobQueue(tx: JobTx, projectId: string) {
    await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${projectId}::text, 19476))`,
    );
}

async function requireQueueCapacity(
    tx: JobTx,
    projectId: string,
    payload: Record<string, unknown>,
) {
    const settings = getConfig();
    await lockJobQueue(tx, projectId);
    const [usage] = await tx
        .select({
            count: sql<number>`count(*)::int`,
            bytes: sql<string>`coalesce(sum((${jobs.payload}->>'objectSize')::bigint), 0)`,
        })
        .from(jobs)
        .where(and(eq(jobs.projectId, projectId), sql`${jobs.state} in ('queued', 'running')`));
    if (
        usage!.count >= settings.project.maxPendingJobs
        || Number(usage!.bytes) + Number(payload.objectSize ?? 0)
            > settings.project.maxPendingJobSize
    ) {
        getMetrics().admissionRejectedTotal.inc({ group: "mirror_queue", reason: "quota" });
        throw ApiError.tooManyRequests("项目待同步的镜像任务已达上限，请稍后重试", 30);
    }
}

async function transitionMirror(
    tx: JobTx,
    jobId: string,
    state: "pending" | "cancelled" | "failed",
    errorCode: string | null = null,
) {
    await tx
        .update(objectMirrorStates)
        .set({
            state,
            errorCode,
            nextRetryAt: null,
            generation: null,
            verifiedAt: null,
        })
        .where(and(eq(objectMirrorStates.jobId, jobId), ne(objectMirrorStates.state, "ready")));
}

export type JobDto = {
    id: string;
    kind: JobKind;
    state: JobState;
    stage: string | null;
    progress: number | null;
    attempt: number;
    maxAttempts: number;
    errorCode: string | null;
    errorMessage: string | null;
    result: Record<string, unknown> | null;
    revision: number;
    createdAt: string;
    startedAt: string | null;
    finishedAt: string | null;
};

export function toJobDto(job: Job): JobDto {
    return {
        id: job.id,
        kind: job.kind,
        state: job.state,
        stage: job.stage,
        progress: job.progress,
        attempt: job.attempt,
        maxAttempts: job.maxAttempts,
        errorCode: job.errorCode,
        errorMessage: job.errorMessage,
        result: job.result,
        revision: job.revision,
        createdAt: job.createdAt.toISOString(),
        startedAt: job.startedAt?.toISOString() ?? null,
        finishedAt: job.finishedAt?.toISOString() ?? null,
    };
}

type CreateJobInput = {
    organizationId: string;
    projectId: string;
    kind: JobKind;
    payload: Record<string, unknown>;
    createdBy?: string | null;
    maxAttempts?: number;
};

export function createJob(
    executor: Pick<Database, "transaction">,
    input: CreateJobInput,
): Promise<Job> {
    return executor.transaction(async (tx) => {
        await requireQueueCapacity(tx, input.projectId, input.payload);
        return insertJob(tx, input);
    });
}

async function insertJob(executor: JobTx, input: CreateJobInput): Promise<Job> {
    const [job] = await executor
        .insert(jobs)
        .values({
            organizationId: input.organizationId,
            projectId: input.projectId,
            kind: input.kind,
            payload: input.createdBy
                ? { ...input.payload, approvedBy: input.createdBy }
                : input.payload,
            createdBy: input.createdBy ?? null,
            maxAttempts:
                input.maxAttempts
                ?? (input.kind === "mirror_object"
                    ? getConfig().mirror.maxRetries
                    : getConfig().worker.maxAttempts),
        })
        .returning();
    if (!job) {
        throw new Error("Failed to create job");
    }
    if (job.kind === "mirror_object") {
        await executor
            .update(objectMirrorStates)
            .set({ jobId: job.id, generation: null })
            .where(
                and(
                    eq(objectMirrorStates.projectId, job.projectId),
                    eq(objectMirrorStates.objectKey, String(job.payload.objectKey)),
                    eq(objectMirrorStates.mirrorId, String(job.payload.mirrorId)),
                    eq(objectMirrorStates.state, "pending"),
                ),
            );
    }
    await executor.insert(jobDispatches).values({
        jobId: job.id,
        dispatchGeneration: 1,
        nextDispatchAt: new Date(),
    });
    return job;
}

export async function getJob(db: Database, projectId: string, jobId: string): Promise<Job | null> {
    const [job] = await db
        .select()
        .from(jobs)
        .where(and(eq(jobs.projectId, projectId), eq(jobs.id, jobId)))
        .limit(1);
    return job ?? null;
}

export async function getJobById(db: Database, jobId: string): Promise<Job | null> {
    const [job] = await db.select().from(jobs).where(eq(jobs.id, jobId)).limit(1);
    return job ?? null;
}

let lastOrganization: string | null = null;

export async function takeDispatchBatch(
    limit = 10,
): Promise<Array<{ jobId: string; generation: number }>> {
    const result = await getDb().execute<{
        jobId: string;
        generation: number;
        organizationId: string;
    }>(sql`
        WITH ranked AS (
            SELECT d.job_id, d.dispatch_generation, j.organization_id,
                row_number() over (
                    partition by j.organization_id
                    order by d.next_dispatch_at + least(j.attempt, 10) * interval '1 second', d.job_id
                ) as turn,
                j.organization_id <= ${lastOrganization}::uuid as rotated
            FROM job_dispatches d
            JOIN jobs j ON j.id = d.job_id
            WHERE d.next_dispatch_at <= now()
              AND d.dispatched_at IS NULL
              AND j.state = 'queued'
              AND d.dispatch_generation = (SELECT max(dispatch_generation)
                                            FROM job_dispatches WHERE job_id = d.job_id)
        ), due AS (
            SELECT r.*
            FROM ranked r
            JOIN job_dispatches d USING (job_id, dispatch_generation)
            WHERE d.dispatched_at IS NULL
            ORDER BY r.turn, r.rotated, r.organization_id
            LIMIT ${limit}
            FOR UPDATE OF d SKIP LOCKED
        ), claimed AS (
            UPDATE job_dispatches d SET dispatched_at = now()
            FROM due WHERE d.job_id = due.job_id AND d.dispatch_generation = due.dispatch_generation
            RETURNING d.job_id, d.dispatch_generation, due.organization_id, due.turn, due.rotated
        )
        SELECT job_id AS "jobId", dispatch_generation AS generation, organization_id AS "organizationId"
        FROM claimed ORDER BY turn, rotated, organization_id
    `);
    lastOrganization = result.rows.at(-1)?.organizationId ?? lastOrganization;
    return result.rows.map(({ jobId, generation }) => ({ jobId, generation }));
}

export async function releaseDispatch(dispatch: {
    jobId: string;
    generation: number;
    retryDelayMs: number;
}): Promise<void> {
    await getDb()
        .update(jobDispatches)
        .set({
            dispatchedAt: null,
            nextDispatchAt: new Date(Date.now() + dispatch.retryDelayMs),
        })
        .where(
            and(
                eq(jobDispatches.jobId, dispatch.jobId),
                eq(jobDispatches.dispatchGeneration, dispatch.generation),
            ),
        );
}

export async function recoverStaleJobs(limit = 10): Promise<number> {
    const db = getDb();
    return db.transaction(async (tx) => {
        const result = await tx.execute(sql`
            SELECT j.id, j.attempt, j.max_attempts, j.state, j.cancel_requested_at
            FROM jobs j
            WHERE (
                j.state = 'running' AND j.lease_expires_at < now()
                )
               OR (
                j.state = 'queued'
                    AND EXISTS (SELECT 1
                                FROM job_dispatches d
                                WHERE d.job_id = j.id
                                  AND d.dispatched_at IS NOT NULL
                                  AND d.dispatched_at < now() - interval '2 minutes'
                    AND d.dispatch_generation = (SELECT max(d2.dispatch_generation)
                                                 FROM job_dispatches d2
                                                 WHERE d2.job_id = j.id))
                )
            ORDER BY j.updated_at
                LIMIT ${limit}
                FOR
            UPDATE OF j SKIP LOCKED
        `);
        const rows = result.rows as Array<{
            id: string;
            attempt: number;
            max_attempts: number;
            state: JobState;
            cancel_requested_at: Date | null;
        }>;
        let recovered = 0;
        for (const row of rows) {
            const cancelled = Boolean(row.cancel_requested_at);
            const exhausted = row.attempt >= row.max_attempts;
            if (row.state === "queued" && !cancelled && !exhausted) {
                // Reuse the BullMQ ID if the original delivery has not been picked up yet.
                await tx
                    .update(jobDispatches)
                    .set({ dispatchedAt: null, nextDispatchAt: new Date() })
                    .where(
                        and(
                            eq(jobDispatches.jobId, row.id),
                            sql`${jobDispatches.dispatchGeneration} =
                            (select max(dispatch_generation) from job_dispatches where job_id = ${row.id})`,
                        ),
                    );
                recovered++;
                continue;
            }
            await transitionMirror(
                tx,
                row.id,
                cancelled ? "cancelled" : exhausted ? "failed" : "pending",
                cancelled ? "MIRROR_CANCELLED" : "LEASE_EXPIRED",
            );
            if (row.state === "running") {
                await tx
                    .update(jobAttempts)
                    .set({
                        state: cancelled ? "cancelled" : exhausted ? "failed" : "retrying",
                        finishedAt: new Date(),
                        errorCode: cancelled ? null : "LEASE_EXPIRED",
                    })
                    .where(
                        and(eq(jobAttempts.jobId, row.id), eq(jobAttempts.attempt, row.attempt)),
                    );
            }
            if (cancelled || exhausted) {
                await tx
                    .update(jobs)
                    .set({
                        state: cancelled ? "cancelled" : "failed",
                        stage: cancelled ? "cancelled" : undefined,
                        executionGeneration: sql`${jobs.executionGeneration}
                        + 1`,
                        errorCode: cancelled ? null : "LEASE_EXPIRED",
                        errorMessage: cancelled ? null : "任务租约过期且达到最大重试次数",
                        leaseOwner: null,
                        leaseExpiresAt: null,
                        finishedAt: new Date(),
                        revision: sql`${jobs.revision}
                        + 1`,
                    })
                    .where(eq(jobs.id, row.id));
                continue;
            }
            const [latest] = await tx
                .select({ generation: jobDispatches.dispatchGeneration })
                .from(jobDispatches)
                .where(eq(jobDispatches.jobId, row.id))
                .orderBy(
                    sql`${jobDispatches.dispatchGeneration}
                DESC`,
                )
                .limit(1);
            const generation = (latest?.generation ?? 0) + 1;
            await tx
                .update(jobs)
                .set({
                    state: "queued",
                    stage: null,
                    progress: null,
                    executionGeneration: sql`${jobs.executionGeneration}
                    + 1`,
                    leaseOwner: null,
                    leaseExpiresAt: null,
                    errorCode: "LEASE_EXPIRED",
                    errorMessage: "任务租约过期，已重新派发",
                    revision: sql`${jobs.revision}
                    + 1`,
                })
                .where(eq(jobs.id, row.id));
            await tx.insert(jobDispatches).values({
                jobId: row.id,
                dispatchGeneration: generation,
                nextDispatchAt: new Date(),
            });
            recovered += 1;
        }
        return recovered;
    });
}

export async function claimJob(input: {
    jobId: string;
    generation: number;
    workerId: string;
}): Promise<Job | null> {
    const db = getDb();
    const leaseSeconds = getConfig().worker.jobLease;
    const claimed = await db.transaction(async (tx) => {
        const [job] = await tx
            .update(jobs)
            .set({
                state: "running",
                executionGeneration: input.generation,
                leaseOwner: input.workerId,
                leaseExpiresAt: new Date(Date.now() + leaseSeconds * 1000),
                heartbeatAt: new Date(),
                startedAt: sql`coalesce(
                ${jobs.startedAt},
                now
                (
                )
                )`,
                attempt: sql`${jobs.attempt}
                + 1`,
                errorCode: null,
                errorMessage: null,
                revision: sql`${jobs.revision}
                + 1`,
            })
            .where(
                and(
                    eq(jobs.id, input.jobId),
                    eq(jobs.state, "queued"),
                    sql`${input.generation}
                    = (
                        SELECT max(d.dispatch_generation)
                        FROM job_dispatches d
                        WHERE d.job_id =
                    ${jobs.id}
                    )`,
                ),
            )
            .returning();
        if (!job) {
            return null;
        }
        await tx
            .update(objectMirrorStates)
            .set({ generation: input.generation })
            .where(eq(objectMirrorStates.jobId, job.id));
        await tx.insert(jobAttempts).values({
            jobId: job.id,
            attempt: job.attempt,
            dispatchGeneration: input.generation,
            state: "running",
            workerId: input.workerId,
        });
        return job;
    });
    if (claimed) {
        publishJobUpdate(claimed.id);
    }
    return claimed;
}

export async function heartbeatJob(input: {
    jobId: string;
    generation: number;
    workerId: string;
}): Promise<boolean> {
    const leaseSeconds = getConfig().worker.jobLease;
    const result = await getDb()
        .update(jobs)
        .set({
            heartbeatAt: new Date(),
            leaseExpiresAt: new Date(Date.now() + leaseSeconds * 1000),
        })
        .where(
            and(
                eq(jobs.id, input.jobId),
                eq(jobs.state, "running"),
                eq(jobs.executionGeneration, input.generation),
                eq(jobs.leaseOwner, input.workerId),
            ),
        )
        .returning({ id: jobs.id });
    return result.length > 0;
}

export async function isCancellationRequested(input: {
    jobId: string;
    generation: number;
}): Promise<boolean> {
    const [row] = await getDb()
        .select({ cancelRequestedAt: jobs.cancelRequestedAt })
        .from(jobs)
        .where(and(eq(jobs.id, input.jobId), eq(jobs.executionGeneration, input.generation)))
        .limit(1);
    return Boolean(row?.cancelRequestedAt);
}

async function finishJob(
    input: { jobId: string; generation: number; result?: Record<string, unknown> },
    state: "succeeded" | "cancelled",
): Promise<boolean> {
    const finishedAt = new Date();
    const changed = await getDb().transaction(async (tx) => {
        const [job] = await tx
            .update(jobs)
            .set({
                state,
                stage: state === "succeeded" ? "done" : "cancelled",
                progress: state === "succeeded" ? 100 : undefined,
                result: state === "succeeded" ? (input.result ?? {}) : null,
                errorCode: null,
                errorMessage: null,
                leaseOwner: null,
                leaseExpiresAt: null,
                finishedAt,
                revision: sql`${jobs.revision}
                + 1`,
            })
            .where(
                and(
                    eq(jobs.id, input.jobId),
                    eq(jobs.state, "running"),
                    eq(jobs.executionGeneration, input.generation),
                    state === "succeeded"
                        ? sql`${jobs.cancelRequestedAt} is null and ${jobs.leaseExpiresAt} > now()
                        and not exists (select 1 from ${objectMirrorStates} m
                            where m.job_id = ${jobs.id} and m.state <> 'ready')`
                        : undefined,
                ),
            )
            .returning({ attempt: jobs.attempt });
        if (!job) {
            return false;
        }
        if (state === "cancelled") {
            await transitionMirror(tx, input.jobId, "cancelled", "MIRROR_CANCELLED");
        }
        await tx
            .update(jobAttempts)
            .set({ state, finishedAt })
            .where(and(eq(jobAttempts.jobId, input.jobId), eq(jobAttempts.attempt, job.attempt)));
        return true;
    });
    if (changed) {
        publishJobUpdate(input.jobId);
    }
    return changed;
}

export async function completeJob(input: {
    jobId: string;
    generation: number;
    result?: Record<string, unknown>;
}): Promise<boolean> {
    return finishJob(input, "succeeded");
}

export async function markJobCancelled(input: {
    jobId: string;
    generation: number;
}): Promise<boolean> {
    return finishJob(input, "cancelled");
}

export async function failJob(input: {
    jobId: string;
    generation: number;
    errorCode: string;
    errorMessage: string;
    retryable: boolean;
}): Promise<boolean> {
    const db = getDb();
    const changed = await db.transaction(async (tx) => {
        const [job] = await tx
            .select()
            .from(jobs)
            .where(
                and(
                    eq(jobs.id, input.jobId),
                    eq(jobs.state, "running"),
                    eq(jobs.executionGeneration, input.generation),
                ),
            )
            .for("update")
            .limit(1);
        if (!job) {
            return false;
        }
        const cancelled = Boolean(job.cancelRequestedAt);
        const shouldRetry = !cancelled && input.retryable && job.attempt < job.maxAttempts;
        await transitionMirror(
            tx,
            job.id,
            cancelled ? "cancelled" : shouldRetry ? "pending" : "failed",
            cancelled ? "MIRROR_CANCELLED" : input.errorCode,
        );
        if (shouldRetry) {
            const [latest] = await tx
                .select({ generation: jobDispatches.dispatchGeneration })
                .from(jobDispatches)
                .where(eq(jobDispatches.jobId, job.id))
                .orderBy(
                    sql`${jobDispatches.dispatchGeneration}
                DESC`,
                )
                .limit(1);
            const generation = (latest?.generation ?? 0) + 1;
            const backoff = Math.min(30_000 * 2 ** Math.max(0, job.attempt - 1), 30 * 60_000);
            const delay = Math.round(backoff * (0.75 + Math.random() * 0.25));
            await tx
                .update(jobs)
                .set({
                    state: "queued",
                    stage: null,
                    progress: null,
                    leaseOwner: null,
                    leaseExpiresAt: null,
                    errorCode: input.errorCode,
                    errorMessage: input.errorMessage,
                    revision: sql`${jobs.revision}
                    + 1`,
                })
                .where(eq(jobs.id, job.id));
            await tx.insert(jobDispatches).values({
                jobId: job.id,
                dispatchGeneration: generation,
                nextDispatchAt: new Date(Date.now() + delay),
            });
        } else {
            await tx
                .update(jobs)
                .set({
                    state: cancelled ? "cancelled" : "failed",
                    stage: cancelled ? "cancelled" : undefined,
                    errorCode: cancelled ? null : input.errorCode,
                    errorMessage: cancelled ? null : input.errorMessage,
                    leaseOwner: null,
                    leaseExpiresAt: null,
                    finishedAt: new Date(),
                    revision: sql`${jobs.revision}
                    + 1`,
                })
                .where(eq(jobs.id, job.id));
        }
        await tx
            .update(jobAttempts)
            .set({
                state: cancelled ? "cancelled" : shouldRetry ? "retrying" : "failed",
                finishedAt: new Date(),
                errorCode: cancelled ? null : input.errorCode,
                errorMessage: cancelled ? null : input.errorMessage,
            })
            .where(and(eq(jobAttempts.jobId, job.id), eq(jobAttempts.attempt, job.attempt)));
        return true;
    });
    if (changed) {
        publishJobUpdate(input.jobId);
    }
    return changed;
}

export async function cancelJob(input: JobRequest): Promise<JobDto> {
    const db = getDb();
    const updated = await db.transaction(async (tx) => {
        const job = await authorizeJob(tx, input);
        if (job.cancelRequestedAt && (job.state === "cancelled" || job.state === "running")) {
            return job;
        }
        if (["succeeded", "failed", "cancelled"].includes(job.state)) {
            throw ApiError.conflict("JOB_NOT_CANCELLABLE", "任务已结束，不能取消");
        }
        const now = new Date();
        const nextState = job.state === "queued" ? "cancelled" : job.state;
        const [row] = await tx
            .update(jobs)
            .set({
                state: nextState,
                cancelRequestedAt: now,
                finishedAt: nextState === "cancelled" ? now : job.finishedAt,
                revision: sql`${jobs.revision}
                + 1`,
            })
            .where(eq(jobs.id, job.id))
            .returning();
        if (!row) {
            throw ApiError.conflict("JOB_NOT_CANCELLABLE", "任务状态已变化");
        }
        await transitionMirror(tx, job.id, "cancelled", "MIRROR_CANCELLED");
        await logJobAction(tx, input, job, "job.cancel");
        return row;
    });
    publishJobUpdate(updated.id);
    return toJobDto(updated);
}

export async function retryJob(input: JobRequest): Promise<JobDto> {
    const db = getDb();
    const dto = await db.transaction(async (tx) => {
        const job = await authorizeJob(tx, input);
        if (job.state !== "failed" && job.state !== "cancelled") {
            throw ApiError.conflict("JOB_NOT_RETRYABLE", "只有失败或取消的任务可以重试");
        }
        const [latest] = await tx
            .select({ generation: jobDispatches.dispatchGeneration })
            .from(jobDispatches)
            .where(eq(jobDispatches.jobId, job.id))
            .orderBy(
                sql`${jobDispatches.dispatchGeneration}
            DESC`,
            )
            .limit(1);
        const generation = (latest?.generation ?? 0) + 1;
        await requireQueueCapacity(tx, job.projectId, job.payload);
        await transitionMirror(tx, job.id, "pending");
        const [updated] = await tx
            .update(jobs)
            .set({
                state: "queued",
                stage: null,
                progress: null,
                maxAttempts: Math.max(job.maxAttempts, job.attempt + 1),
                payload: input.userId ? { ...job.payload, approvedBy: input.userId } : job.payload,
                cancelRequestedAt: null,
                errorCode: null,
                errorMessage: null,
                leaseOwner: null,
                leaseExpiresAt: null,
                finishedAt: null,
                revision: sql`${jobs.revision}
                + 1`,
            })
            .where(eq(jobs.id, job.id))
            .returning();
        if (!updated) {
            throw new Error("Failed to retry job");
        }
        await logJobAction(tx, input, job, "job.retry");
        await tx.insert(jobDispatches).values({
            jobId: job.id,
            dispatchGeneration: generation,
            nextDispatchAt: new Date(),
        });
        return toJobDto(updated);
    });
    publishJobUpdate(dto.id);
    return dto;
}
