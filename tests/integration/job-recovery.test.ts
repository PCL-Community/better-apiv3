import { getDb } from "@/infrastructure/db";
import { jobAttempts, jobs } from "@/infrastructure/db/schema";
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
import { beforeEach, describe, expect, it } from "vitest";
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
