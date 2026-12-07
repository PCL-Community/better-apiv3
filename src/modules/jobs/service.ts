import { type Database, getDb } from "@/infrastructure/db";
import { type Job, jobAttempts, jobDispatches, jobs } from "@/infrastructure/db/schema";
import type { JobKind, JobState } from "@/infrastructure/db/schema/enums";
import { getEnv } from "@/infrastructure/env";
import { ApiError } from "@/infrastructure/http/errors";
import { and, eq, sql } from "drizzle-orm";

import { publishJobUpdate } from "./events";

export type JobExecutor = Pick<Database, "insert">;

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

export async function createJob(
    executor: JobExecutor,
    input: {
        organizationId: string;
        projectId: string;
        kind: JobKind;
        payload: Record<string, unknown>;
        createdBy?: string | null;
        maxAttempts?: number;
    },
): Promise<Job> {
    const [job] = await executor
        .insert(jobs)
        .values({
            organizationId: input.organizationId,
            projectId: input.projectId,
            kind: input.kind,
            payload: input.payload,
            createdBy: input.createdBy ?? null,
            maxAttempts: input.maxAttempts ?? getEnv().JOB_MAX_ATTEMPTS,
        })
        .returning();
    if (!job) {
        throw new Error("Failed to create job");
    }
    await executor.insert(jobDispatches).values({
        jobId: job.id,
        dispatchGeneration: 1,
        nextDispatchAt: new Date(),
    });
    return job;
}

export async function getJob(
    db: Database,
    projectId: string,
    jobId: string,
): Promise<Job | null> {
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

export async function takeDispatchBatch(limit = 10): Promise<
    Array<{ jobId: string; generation: number }>
> {
    const db = getDb();
    return db.transaction(async (tx) => {
        const result = await tx.execute(sql`
            SELECT d.job_id, d.dispatch_generation
            FROM job_dispatches d
                     JOIN jobs j ON j.id = d.job_id
            WHERE d.next_dispatch_at <= now()
              AND d.dispatched_at IS NULL
              AND j.state = 'queued'
            ORDER BY d.next_dispatch_at, d.job_id
                LIMIT ${limit}
                FOR
            UPDATE OF d SKIP LOCKED
        `);
        const rows = result.rows as Array<{ job_id: string; dispatch_generation: number }>;
        for (const row of rows) {
            await tx
                .update(jobDispatches)
                .set({ dispatchedAt: new Date() })
                .where(
                    and(
                        eq(jobDispatches.jobId, row.job_id),
                        eq(jobDispatches.dispatchGeneration, row.dispatch_generation),
                    ),
                );
        }
        return rows.map((row) => (
            {
                jobId: row.job_id,
                generation: row.dispatch_generation,
            }
        ));
    });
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
            SELECT j.id, j.attempt, j.max_attempts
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
        }>;
        let recovered = 0;
        for (const row of rows) {
            if (row.attempt >= row.max_attempts) {
                await tx
                    .update(jobs)
                    .set({
                        state: "failed",
                        executionGeneration: sql`${jobs.executionGeneration}
                        + 1`,
                        errorCode: "LEASE_EXPIRED",
                        errorMessage: "任务租约过期且达到最大重试次数",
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
                .orderBy(sql`${jobDispatches.dispatchGeneration}
                DESC`)
                .limit(1);
            const generation = (
                                   latest?.generation ?? 0
                               ) + 1;
            await tx
                .update(jobs)
                .set({
                    state: "queued",
                    stage: null,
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
    const leaseSeconds = getEnv().JOB_LEASE_SECONDS;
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
    const leaseSeconds = getEnv().JOB_LEASE_SECONDS;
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
        .where(
            and(eq(jobs.id, input.jobId), eq(jobs.executionGeneration, input.generation)),
        )
        .limit(1);
    return Boolean(row?.cancelRequestedAt);
}

export async function updateJobProgress(input: {
    jobId: string;
    generation: number;
    stage?: string | null;
    progress?: number | null;
}): Promise<boolean> {
    const patch: Partial<typeof jobs.$inferInsert> = {
        revision: sql`${jobs.revision}
        + 1` as unknown as number,
    };
    if (input.stage !== undefined) {
        patch.stage = input.stage;
    }
    if (input.progress !== undefined) {
        patch.progress = input.progress;
    }
    const result = await getDb()
        .update(jobs)
        .set(patch)
        .where(
            and(
                eq(jobs.id, input.jobId),
                eq(jobs.state, "running"),
                eq(jobs.executionGeneration, input.generation),
            ),
        )
        .returning({ id: jobs.id });
    if (result.length > 0) {
        publishJobUpdate(input.jobId);
    }
    return result.length > 0;
}

export async function completeJob(input: {
    jobId: string;
    generation: number;
    result?: Record<string, unknown>;
}): Promise<boolean> {
    const db = getDb();
    const result = await db
        .update(jobs)
        .set({
            state: "succeeded",
            stage: "done",
            progress: 100,
            result: input.result ?? {},
            errorCode: null,
            errorMessage: null,
            leaseOwner: null,
            leaseExpiresAt: null,
            finishedAt: new Date(),
            revision: sql`${jobs.revision}
            + 1` as unknown as number,
        })
        .where(
            and(
                eq(jobs.id, input.jobId),
                eq(jobs.state, "running"),
                eq(jobs.executionGeneration, input.generation),
            ),
        )
        .returning({ id: jobs.id, attempt: jobs.attempt });
    if (result[0]) {
        await db
            .update(jobAttempts)
            .set({ state: "succeeded", finishedAt: new Date() })
            .where(
                and(
                    eq(jobAttempts.jobId, input.jobId),
                    eq(jobAttempts.attempt, result[0].attempt),
                ),
            );
        publishJobUpdate(input.jobId);
    }
    return result.length > 0;
}

export async function markJobCancelled(input: {
    jobId: string;
    generation: number;
}): Promise<void> {
    const db = getDb();
    const [job] = await db
        .select({ attempt: jobs.attempt })
        .from(jobs)
        .where(eq(jobs.id, input.jobId))
        .limit(1);
    await db
        .update(jobs)
        .set({
            state: "cancelled",
            stage: "cancelled",
            leaseOwner: null,
            leaseExpiresAt: null,
            finishedAt: new Date(),
            revision: sql`${jobs.revision}
            + 1`,
        })
        .where(
            and(
                eq(jobs.id, input.jobId),
                eq(jobs.executionGeneration, input.generation),
            ),
        );
    if (job) {
        await db
            .update(jobAttempts)
            .set({ state: "cancelled", finishedAt: new Date() })
            .where(
                and(
                    eq(jobAttempts.jobId, input.jobId),
                    eq(jobAttempts.attempt, job.attempt),
                ),
            );
    }
    publishJobUpdate(input.jobId);
}

export async function failJob(input: {
    jobId: string;
    generation: number;
    errorCode: string;
    errorMessage: string;
    retryable: boolean;
}): Promise<void> {
    const db = getDb();
    await db.transaction(async (tx) => {
        const [job] = await tx
            .select()
            .from(jobs)
            .where(
                and(
                    eq(jobs.id, input.jobId),
                    eq(jobs.executionGeneration, input.generation),
                ),
            )
            .limit(1);
        if (!job) {
            return;
        }
        const shouldRetry = input.retryable && job.attempt < job.maxAttempts;
        if (shouldRetry) {
            const [latest] = await tx
                .select({ generation: jobDispatches.dispatchGeneration })
                .from(jobDispatches)
                .where(eq(jobDispatches.jobId, job.id))
                .orderBy(sql`${jobDispatches.dispatchGeneration}
                DESC`)
                .limit(1);
            const generation = (
                                   latest?.generation ?? 0
                               ) + 1;
            const delay = Math.min(30_000 * 2 ** Math.max(0, job.attempt - 1), 30 * 60_000);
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
                    state: "failed",
                    errorCode: input.errorCode,
                    errorMessage: input.errorMessage,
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
                state: shouldRetry
                    ? "retrying"
                    : "failed",
                finishedAt: new Date(),
                errorCode: input.errorCode,
                errorMessage: input.errorMessage,
            })
            .where(
                and(
                    eq(jobAttempts.jobId, job.id),
                    eq(jobAttempts.attempt, job.attempt),
                ),
            );
    });
    publishJobUpdate(input.jobId);
}

export async function cancelJob(input: {
    projectId: string;
    jobId: string;
}): Promise<JobDto> {
    const db = getDb();
    const updated = await db.transaction(async (tx) => {
        const [job] = await tx
            .select()
            .from(jobs)
            .where(and(eq(jobs.projectId, input.projectId), eq(jobs.id, input.jobId)))
            .for("update");
        if (!job) {
            throw ApiError.notFound("JOB_NOT_FOUND", "任务不存在");
        }
        if (["succeeded", "failed", "cancelled"].includes(job.state)) {
            throw ApiError.conflict("JOB_NOT_CANCELLABLE", "任务已结束，不能取消");
        }
        const now = new Date();
        const nextState = job.state === "queued"
            ? "cancelled"
            : job.state;
        const [row] = await tx
            .update(jobs)
            .set({
                state: nextState,
                cancelRequestedAt: now,
                finishedAt: nextState === "cancelled"
                    ? now
                    : job.finishedAt,
                revision: sql`${jobs.revision}
                + 1`,
            })
            .where(eq(jobs.id, job.id))
            .returning();
        if (!row) {
            throw ApiError.conflict("JOB_NOT_CANCELLABLE", "任务状态已变化");
        }
        return row;
    });
    publishJobUpdate(updated.id);
    return toJobDto(updated);
}

export async function retryJob(input: {
    projectId: string;
    jobId: string;
}): Promise<JobDto> {
    const db = getDb();
    const dto = await db.transaction(async (tx) => {
        const [job] = await tx
            .select()
            .from(jobs)
            .where(and(eq(jobs.projectId, input.projectId), eq(jobs.id, input.jobId)))
            .for("update");
        if (!job) {
            throw ApiError.notFound("JOB_NOT_FOUND", "任务不存在");
        }
        if (job.state !== "failed" && job.state !== "cancelled") {
            throw ApiError.conflict("JOB_NOT_RETRYABLE", "只有失败或取消的任务可以重试");
        }
        const [latest] = await tx
            .select({ generation: jobDispatches.dispatchGeneration })
            .from(jobDispatches)
            .where(eq(jobDispatches.jobId, job.id))
            .orderBy(sql`${jobDispatches.dispatchGeneration}
            DESC`)
            .limit(1);
        const generation = (
                               latest?.generation ?? 0
                           ) + 1;
        const [updated] = await tx
            .update(jobs)
            .set({
                state: "queued",
                stage: null,
                progress: null,
                maxAttempts: Math.max(job.maxAttempts, job.attempt + 1),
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
