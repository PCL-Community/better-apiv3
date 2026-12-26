import { getDb } from "@/infrastructure/db";
import { sparklePublications } from "@/infrastructure/db/schema";
import { getEnv } from "@/infrastructure/env";
import { ApiError } from "@/infrastructure/http/errors";
import { sparklePublicationKey } from "@/infrastructure/storage/keys";
import { getStorageBucket, putObject } from "@/infrastructure/storage/s3";
import { recordAudit } from "@/modules/audit/service";
import { isCancellationRequested, updateJobProgress } from "@/modules/jobs/service";
import { buildSparkleXmlArtifacts } from "@/modules/sparkle/service";
import { and, eq, sql } from "drizzle-orm";

import { CancelledJobError, JobError } from "../lib/errors";
import type { WorkerJobContext } from "./verify-artifact";

type SparkleKey = { scheme: "ml-dsa-87" | "rsa-4096"; keyId: string };

function parseKeys(value: unknown): SparkleKey[] {
    if (!Array.isArray(value)) {
        throw new JobError("JOB_PAYLOAD_INVALID", "Sparkle 任务缺少签名密钥", false);
    }
    const keys = value
        .map((item) => item as { scheme?: string; keyId?: string })
        .filter((item) => item.scheme && item.keyId)
        .map((item) => (
            {
                scheme: item.scheme as SparkleKey["scheme"],
                keyId: item.keyId!,
            }
        ));
    if (
        !keys.some((key) => key.scheme === "ml-dsa-87") ||
        !keys.some((key) => key.scheme === "rsa-4096")
    ) {
        throw new JobError(
            "SIGNING_KEYS_MISSING",
            "Sparkle 缺少 ML-DSA-87 或 RSA-4096 密钥",
            false,
        );
    }
    return keys;
}

export async function processPrepareSparkle(
    context: WorkerJobContext,
): Promise<Record<string, unknown>> {
    const payload = context.payload;
    const kind = payload.kind === "pause"
        ? "pause"
        : "release";
    const channelId = String(payload.channelId ?? "");
    const targetId = String(payload.targetId ?? "");
    const releaseId = payload.releaseId
        ? String(payload.releaseId)
        : null;
    const deploymentId = String(payload.deploymentId ?? "");
    const deploymentSequence = Number(payload.deploymentSequence);
    const requestedPublicationSequence = Number(payload.publicationSequence);
    const keys = parseKeys(payload.keys);

    if (
        !channelId ||
        !targetId ||
        !deploymentId ||
        !Number.isInteger(deploymentSequence) ||
        !Number.isInteger(requestedPublicationSequence)
    ) {
        throw new JobError("JOB_PAYLOAD_INVALID", "Sparkle 任务参数不完整", false);
    }

    if (await isCancellationRequested(context)) {
        throw new CancelledJobError();
    }

    await updateJobProgress({
        jobId: context.jobId,
        generation: context.generation,
        stage: "building_xml",
        progress: 25,
    });

    const db = getDb();
    const [existingSameSeq] = await db
        .select()
        .from(sparklePublications)
        .where(
            and(
                eq(sparklePublications.channelId, channelId),
                eq(sparklePublications.targetId, targetId),
                eq(sparklePublications.publicationSequence, requestedPublicationSequence),
            ),
        )
        .limit(1);
    if (existingSameSeq) {
        if (
            existingSameSeq.kind !== kind ||
            existingSameSeq.releaseId !== releaseId ||
            existingSameSeq.deploymentSequence !== deploymentSequence
        ) {
            throw new JobError(
                "SPARKLE_SEQUENCE_CONFLICT",
                "Sparkle 发布序号已被占用，请重新准备",
                false,
            );
        }
        return {
            publicationId: existingSameSeq.id,
            sha256: existingSameSeq.sha256,
            objectKey: existingSameSeq.objectKey,
        };
    }

    const now = new Date();
    const expiresAt = new Date(
        now.getTime() + getEnv().MANIFEST_EXPIRY_DAYS * 24 * 60 * 60 * 1000,
    );

    let built;
    try {
        built = await buildSparkleXmlArtifacts({
            projectId: context.projectId,
            channelId,
            targetId,
            kind,
            releaseId,
            deploymentId,
            deploymentSequence,
            publicationSequence: requestedPublicationSequence,
            keys,
            publishedAt: now,
            expiresAt,
        });
    } catch (error) {
        if (error instanceof ApiError) {
            throw new JobError(error.code, error.message, false);
        }
        throw error;
    }

    if (await isCancellationRequested(context)) {
        throw new CancelledJobError();
    }

    await updateJobProgress({
        jobId: context.jobId,
        generation: context.generation,
        stage: "uploading_xml",
        progress: 70,
    });

    const objectKey = sparklePublicationKey({
        projectId: context.projectId,
        sha256: built.sha256,
    });
    await putObject({
        bucket: getStorageBucket(),
        key: objectKey,
        body: built.bytes,
        contentType: "application/xml; charset=utf-8",
        cacheControl: "public, max-age=31536000, immutable",
        ifNoneMatch: true,
    });

    const created = await db.transaction(async (tx) => {
        const [maxSeq] = await tx
            .select({
                value: sql<number>`cast(coalesce(max(
                ${sparklePublications.publicationSequence}
                ),
                0
                )
                as
                int
                )`,
            })
            .from(sparklePublications)
            .where(
                and(
                    eq(sparklePublications.channelId, channelId),
                    eq(sparklePublications.targetId, targetId),
                ),
            );
        if ((
                maxSeq?.value ?? 0
            ) >= requestedPublicationSequence) {
            throw new JobError(
                "SPARKLE_SEQUENCE_CONFLICT",
                "Sparkle 发布序号已过期，请重新准备",
                false,
            );
        }

        const [row] = await tx
            .insert(sparklePublications)
            .values({
                organizationId: context.organizationId,
                projectId: context.projectId,
                channelId,
                targetId,
                releaseId: kind === "release"
                    ? releaseId
                    : null,
                deploymentId: null,
                kind,
                deploymentSequence,
                publicationSequence: requestedPublicationSequence,
                objectKey,
                sha256: built.sha256,
                signaturePolicySnapshot: built.signaturePolicy,
                expiresAt,
                state: "awaiting_signature",
            })
            .returning();
        if (!row) {
            throw new Error("Failed to create Sparkle publication");
        }
        await recordAudit(tx, {
            organizationId: context.organizationId,
            actorUserId: null,
            action: "sparkle.prepared",
            targetType: "sparkle_publication",
            targetId: row.id,
            metadata: {
                projectId: context.projectId,
                channelId,
                targetId,
                kind,
                sha256: row.sha256,
            },
            requestId: null,
        });
        return row;
    });

    await updateJobProgress({
        jobId: context.jobId,
        generation: context.generation,
        stage: "awaiting_signature",
        progress: 100,
    });

    return {
        publicationId: created.id,
        sha256: created.sha256,
        objectKey: created.objectKey,
    };
}
