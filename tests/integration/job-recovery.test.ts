import * as runtime from "@/infrastructure/config";
import { getDb } from "@/infrastructure/db";
import { jobAttempts, jobDispatches, jobs } from "@/infrastructure/db/schema";
import {
    cancelJob,
    claimJob,
    completeJob,
    createJob,
    failJob,
    getJobById,
    markJobCancelled,
    recoverStaleJobs,
    retryJob,
    takeDispatchBatch,
} from "@/modules/jobs/service";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createOrganization, createProject, truncateAll } from "../helpers/db";

const organizationId = "11111111-1111-4111-8111-111111111111";
const projectId = "22222222-2222-4222-8222-222222222222";

async function enqueue() {
    const job = await createJob(getDb(), {
        organizationId,
        projectId,
        kind: "mirror_object",
        payload: { objectKey: "automation/test.bin", mirrorId: crypto.randomUUID() },
        maxAttempts: 3,
    });
    return { jobId: job.id, generation: 1, workerId: "worker-a" };
}

describe("job recovery", () => {
    beforeEach(async () => {
        await truncateAll();
        await createOrganization({ id: organizationId, slug: "jobs", name: "Jobs" });
        await createProject({ id: projectId, organizationId, slug: "recovery" });
    });

    it("dispatches only the latest generation once across concurrent workers", async () => {
        const { jobId } = await enqueue();
        await cancelJob({ jobId, projectId });
        await retryJob({ jobId, projectId });
        const batches = await Promise.all([takeDispatchBatch(), takeDispatchBatch()]);
        expect(batches.flat()).toEqual([{ jobId, generation: 2 }]);
    });

    it("reserves queue capacity atomically, including manual retries", async () => {
        const first = await enqueue();
        await cancelJob({ projectId, jobId: first.jobId });
        const config = runtime.getConfig();
        const limits = vi.spyOn(runtime, "getConfig").mockReturnValue({
            ...config,
            project: { ...config.project, maxPendingJobs: 1 },
        });
        try {
            const admissions = await Promise.allSettled([enqueue(), enqueue()]);
            const accepted = admissions.filter((job) => job.status === "fulfilled");
            expect(accepted).toHaveLength(1);
            const request = { projectId, jobId: first.jobId };
            await expect(retryJob(request)).rejects.toMatchObject({ status: 429 });
            await cancelJob({ projectId, jobId: accepted[0]!.value.jobId });
            await expect(retryJob(request)).resolves.toMatchObject({ state: "queued" });
            expect(await takeDispatchBatch()).toEqual([{ jobId: first.jobId, generation: 2 }]);
        } finally {
            limits.mockRestore();
        }
    });

    it("rotates organizations even when only one worker slot is free", async () => {
        const org = { id: crypto.randomUUID(), slug: "other", name: "Other" };
        await createOrganization(org);
        const project = await createProject({ organizationId: org.id, slug: "other-project" });
        const jobsByOrg = new Map<string, string>();
        for (const [orgId, id] of [
            [organizationId, projectId],
            [org.id, project.id],
        ] as const) {
            for (let i = 0; i < 2; i++) {
                const job = await createJob(getDb(), {
                    organizationId: orgId,
                    projectId: id,
                    kind: "mirror_object",
                    payload: {
                        objectKey: "file-" + i,
                        mirrorId: crypto.randomUUID(),
                        objectSize: 1,
                    },
                });
                jobsByOrg.set(job.id, orgId);
            }
        }
        const first = (await takeDispatchBatch(1))[0]!;
        const second = (await takeDispatchBatch(1))[0]!;
        expect(jobsByOrg.get(first.jobId)).not.toBe(jobsByOrg.get(second.jobId));
        expect(await takeDispatchBatch(10)).toHaveLength(2);
    });

    it("reuses the dispatch identifier if a queued delivery is never acknowledged", async () => {
        const job = await enqueue();
        const sent = await takeDispatchBatch();
        await getDb()
            .update(jobDispatches)
            .set({ dispatchedAt: new Date(0) })
            .where(eq(jobDispatches.jobId, job.jobId));
        expect(await recoverStaleJobs()).toBe(1);
        expect(await takeDispatchBatch()).toEqual(sent);
        expect(await claimJob(job)).toMatchObject({ attempt: 1 });
        expect(await claimJob(job)).toBeNull();
    });

    it("ignores stale cancellation and failure after a lease is recovered", async () => {
        const first = await enqueue();
        const { jobId } = first;
        await claimJob(first);
        await getDb()
            .update(jobs)
            .set({ leaseExpiresAt: new Date(0) })
            .where(eq(jobs.id, jobId));
        expect(await recoverStaleJobs()).toBe(1);
        const second = { jobId, generation: 2, workerId: "worker-b" };
        expect(await claimJob(second)).toMatchObject({ attempt: 2 });
        expect(await markJobCancelled(first)).toBe(false);
        const attempts = await getDb()
            .select()
            .from(jobAttempts)
            .where(eq(jobAttempts.jobId, jobId))
            .orderBy(jobAttempts.attempt);
        expect(attempts).toMatchObject([
            { state: "retrying", finishedAt: expect.any(Date) },
            { state: "running", finishedAt: null },
        ]);
        expect(await completeJob(second)).toBe(true);
        expect(
            await failJob({
                ...second,
                retryable: true,
                errorCode: "LATE",
                errorMessage: "late result",
            }),
        ).toBe(false);
        expect(await getJobById(getDb(), jobId)).toMatchObject({ state: "succeeded" });
    });

    it("does not redispatch a cancelled job after the worker loses its lease", async () => {
        const first = await enqueue();
        const { jobId } = first;
        await claimJob(first);
        await cancelJob({ jobId, projectId });
        await getDb()
            .update(jobs)
            .set({ leaseExpiresAt: new Date(0) })
            .where(eq(jobs.id, jobId));
        await recoverStaleJobs();
        expect(await getJobById(getDb(), jobId)).toMatchObject({ state: "cancelled" });
        expect(await takeDispatchBatch()).toEqual([]);
    });
});
