import { jobKindValues, jobStateValues } from "@/infrastructure/db/schema/enums";
import { z } from "@hono/zod-openapi";

export const JobKindSchema = z.enum(jobKindValues).openapi("JobKind");
export const JobStateSchema = z.enum(jobStateValues).openapi("JobState");

export const JobSchema = z
    .object({
        id: z.uuid(),
        kind: JobKindSchema,
        state: JobStateSchema,
        stage: z.string().nullable(),
        progress: z.number().int().nullable(),
        attempt: z.number().int(),
        maxAttempts: z.number().int(),
        errorCode: z.string().nullable(),
        errorMessage: z.string().nullable(),
        result: z.record(z.string(), z.unknown()).nullable(),
        revision: z.number().int(),
        createdAt: z.iso.datetime(),
        startedAt: z.iso.datetime().nullable(),
        finishedAt: z.iso.datetime().nullable(),
    })
    .openapi("Job");

export const JobParamsSchema = z.object({
    orgId: z.uuid(),
    projectId: z.uuid(),
    jobId: z.uuid(),
});

export type JobResponse = z.infer<typeof JobSchema>;
