import { getDb, getPool } from "@/infrastructure/db";
import {
    channelRepoMemberships,
    channels,
    projectRepoConfigs,
    projects,
    repoPackages,
    repoPublicationFiles,
    repoPublications,
} from "@/infrastructure/db/schema";
import type { RepoFormat } from "@/infrastructure/db/schema/enums";
import { getEnv } from "@/infrastructure/env";
import { getMetrics } from "@/infrastructure/metrics";
import { repoSnapshotFileKey } from "@/infrastructure/storage/keys";
import { getStorageBucket, putObject, readObjectStream } from "@/infrastructure/storage/s3";
import { recordAudit } from "@/modules/audit/service";
import { isCancellationRequested, updateJobProgress } from "@/modules/jobs/service";
import {
    type AptSnapshotPackage,
    buildAptSnapshotMetadata,
    type BuiltRepoFile,
} from "@/modules/repositories/apt";
import { buildRpmSnapshotMetadata } from "@/modules/repositories/rpm";
import { and, eq, isNull, sql } from "drizzle-orm";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CancelledJobError, JobError } from "../lib/errors";
import { downloadWebStreamToFile } from "../lib/streams";
import type { WorkerJobContext } from "./verify-artifact";

export async function processBuildRepoSnapshot(
    context: WorkerJobContext,
): Promise<Record<string, unknown>> {
    const payload = context.payload;
    const channelId = String(payload.channelId ?? "");
    const format = payload.format === "apt" || payload.format === "rpm"
        ? payload.format
        : null;
    const repoArch =
        payload.repoArch === "x86_64" || payload.repoArch === "aarch64"
            ? payload.repoArch
            : null;
    const source =
        payload.source === "release" ||
        payload.source === "withdrawal" ||
        payload.source === "renewal" ||
        payload.source === "rebuild"
            ? payload.source
            : "rebuild";

    if (!channelId || !format) {
        throw new JobError("JOB_PAYLOAD_INVALID", "快照任务缺少 channelId 或 format", false);
    }
    if (format === "apt" && repoArch !== null) {
        throw new JobError("JOB_PAYLOAD_INVALID", "APT 快照不支持指定 repoArch", false);
    }
    if (format === "rpm" && repoArch === null) {
        throw new JobError("JOB_PAYLOAD_INVALID", "RPM 快照必须指定 repoArch", false);
    }

    const repoArchKey = format === "apt"
        ? "__all__"
        : repoArch!;
    const advisoryKey = `repo-build:${channelId}:${format}:${repoArchKey}`;
    const pgClient = await getPool().connect();
    await pgClient.query("SELECT pg_advisory_lock(hashtext($1))", [advisoryKey]);

    const startedAt = Date.now();
    try {
        if (await isCancellationRequested(context)) {
            throw new CancelledJobError();
        }
        await updateJobProgress({
            jobId: context.jobId,
            generation: context.generation,
            stage: "loading_memberships",
            progress: 15,
        });

        const db = getDb();
        const [channel] = await db
            .select()
            .from(channels)
            .where(and(eq(channels.projectId, context.projectId), eq(channels.id, channelId)))
            .limit(1);
        if (!channel) {
            throw new JobError("CHANNEL_NOT_FOUND", "频道不存在", false);
        }
        const [project] = await db
            .select()
            .from(projects)
            .where(eq(projects.id, context.projectId))
            .limit(1);
        if (!project) {
            throw new JobError("PROJECT_NOT_FOUND", "项目不存在", false);
        }
        const [config] = await db
            .select()
            .from(projectRepoConfigs)
            .where(
                and(
                    eq(projectRepoConfigs.projectId, context.projectId),
                    eq(projectRepoConfigs.format, format),
                ),
            )
            .limit(1);
        if (!config || !config.enabled) {
            throw new JobError("REPO_NOT_CONFIGURED", "软件仓库配置未启用", false);
        }

        const memberRows = await db
            .select({ pkg: repoPackages })
            .from(channelRepoMemberships)
            .innerJoin(repoPackages, eq(channelRepoMemberships.repoPackageId, repoPackages.id))
            .where(
                and(
                    eq(channelRepoMemberships.channelId, channelId),
                    eq(channelRepoMemberships.format, format),
                    eq(repoPackages.state, "verified"),
                    isNull(channelRepoMemberships.removedAt),
                    ...(
                        repoArch
                            ? [eq(repoPackages.repoArch, repoArch)]
                            : []
                    ),
                ),
            );

        await updateJobProgress({
            jobId: context.jobId,
            generation: context.generation,
            stage: "building_metadata",
            progress: 40,
        });

        const publicationId = randomUUID();
        const now = new Date();
        let validUntil: Date;
        let unsignedLogicalPath: string;
        let unsignedBytes: Buffer;
        let unsignedSha256: string;
        let files: BuiltRepoFile[];

        if (format === "apt") {
            validUntil = new Date(now.getTime() + config.aptValidUntilDays * 86_400_000);
            const aptPackages: AptSnapshotPackage[] = memberRows.map(({ pkg }) => {
                const control = pkg.controlMetadata ?? {};
                const sha512 =
                    typeof control.sha512 === "string" && control.sha512.length === 128
                        ? control.sha512
                        : createHash("sha512").update(pkg.verifiedSha256 ?? "").digest("hex");
                return {
                    packageName: pkg.packageName ?? pkg.fileName,
                    packageVersion: pkg.packageVersion ?? "0.0.0",
                    repoArch: pkg.repoArch as "amd64" | "arm64",
                    fileName: pkg.fileName,
                    verifiedSha256: pkg.verifiedSha256!,
                    verifiedSha512: sha512,
                    verifiedSize: pkg.verifiedSize!,
                    controlMetadata: control,
                };
            });

            const builtApt = await buildAptSnapshotMetadata({
                origin: config.aptOrigin || project.slug,
                label: config.aptLabel || project.name,
                channelSlug: channel.slug,
                component: config.aptComponent,
                now,
                validUntil,
                packages: aptPackages,
            });
            unsignedLogicalPath = builtApt.releaseLogicalPath;
            unsignedBytes = builtApt.releaseBytes;
            unsignedSha256 = builtApt.releaseSha256;
            files = builtApt.files;
        } else {
            const expiryDays = Math.max(config.aptValidUntilDays, getEnv().MANIFEST_EXPIRY_DAYS);
            validUntil = new Date(now.getTime() + expiryDays * 86_400_000);
            const downloadDir = await mkdtemp(join(tmpdir(), "apiv3-rpmbuild-"));
            try {
                const rpmInputs: Array<{ fileName: string; localFilePath: string }> = [];
                for (let i = 0; i < memberRows.length; i += 1) {
                    const { pkg } = memberRows[i]!;
                    if (!pkg.objectKey) {
                        throw new JobError(
                            "REPO_PACKAGE_OBJECT_MISSING",
                            `软件包 ${pkg.id} 缺少存储对象`,
                            false,
                        );
                    }
                    const localPath = join(downloadDir, `${i}-${pkg.fileName}`);
                    const stream = await readObjectStream({
                        bucket: getStorageBucket(),
                        key: pkg.objectKey,
                    });
                    await downloadWebStreamToFile(stream, localPath);
                    rpmInputs.push({ fileName: pkg.fileName, localFilePath: localPath });
                }

                const builtRpm = await buildRpmSnapshotMetadata({
                    repoArch: repoArch!,
                    packages: rpmInputs,
                });
                unsignedLogicalPath = builtRpm.repomdLogicalPath;
                unsignedBytes = builtRpm.repomdBytes;
                unsignedSha256 = builtRpm.repomdSha256;
                files = builtRpm.files;
            } finally {
                await rm(downloadDir, { recursive: true, force: true }).catch(() => undefined);
            }
        }

        if (await isCancellationRequested(context)) {
            throw new CancelledJobError();
        }
        await updateJobProgress({
            jobId: context.jobId,
            generation: context.generation,
            stage: "uploading_snapshot",
            progress: 75,
        });

        const uploadedEntries: Array<{
            logicalPath: string;
            objectKey: string;
            sha256: string;
            size: number;
            contentType: string;
            isImmutable: boolean;
        }> = [];
        let unsignedEntryKey: string | null = null;

        for (const file of files) {
            const objectKey = repoSnapshotFileKey({
                projectId: context.projectId,
                publicationId,
                logicalPath: file.logicalPath,
            });
            await putObject({
                key: objectKey,
                body: file.content,
                contentType: file.contentType,
                cacheControl: file.isImmutable
                    ? "public, max-age=31536000, immutable"
                    : "no-cache",
            });
            if (file.logicalPath === unsignedLogicalPath) {
                unsignedEntryKey = objectKey;
            }
            uploadedEntries.push({
                logicalPath: file.logicalPath,
                objectKey,
                sha256: file.sha256,
                size: file.size,
                contentType: file.contentType,
                isImmutable: file.isImmutable,
            });
        }

        const resolvedSha256 = createHash("sha256").update(unsignedBytes).digest("hex");
        if (resolvedSha256 !== unsignedSha256 || !unsignedEntryKey) {
            throw new Error("Unsigned repository entry consistency check failed");
        }

        const publication = await db.transaction(async (tx) => {
            await tx
                .select({ id: channels.id })
                .from(channels)
                .where(eq(channels.id, channelId))
                .for("update");
            const [maxSeqRow] = await tx
                .select({
                    value: sql<number>`cast(coalesce(max(
                    ${repoPublications.publicationSequence}
                    ),
                    0
                    )
                    as
                    int
                    )`,
                })
                .from(repoPublications)
                .where(
                    and(
                        eq(repoPublications.channelId, channelId),
                        eq(repoPublications.format, format as RepoFormat),
                        sql`COALESCE(
                        ${repoPublications.repoArch},
                        '__all__'
                        )
                        =
                        ${repoArchKey}`,
                    ),
                );
            const nextSequence = (
                                     maxSeqRow?.value ?? 0
                                 ) + 1;

            const [inserted] = await tx
                .insert(repoPublications)
                .values({
                    id: publicationId,
                    organizationId: context.organizationId,
                    projectId: context.projectId,
                    channelId,
                    format,
                    repoArch,
                    publicationSequence: nextSequence,
                    source,
                    state: "awaiting_signature",
                    unsignedEntryKey,
                    unsignedEntrySha256: unsignedSha256,
                    validUntil,
                    packageCount: memberRows.length,
                })
                .returning();
            if (!inserted) {
                throw new Error("Failed to insert repo publication");
            }
            if (uploadedEntries.length > 0) {
                await tx.insert(repoPublicationFiles).values(
                    uploadedEntries.map((entry) => (
                        {
                            publicationId,
                            logicalPath: entry.logicalPath,
                            objectKey: entry.objectKey,
                            sha256: entry.sha256,
                            size: entry.size,
                            contentType: entry.contentType,
                            isImmutable: entry.isImmutable,
                        }
                    )),
                );
            }
            await recordAudit(tx, {
                organizationId: context.organizationId,
                actorUserId: null,
                action: "repo.snapshot_built",
                targetType: "repo_publication",
                targetId: publicationId,
                metadata: {
                    projectId: context.projectId,
                    channelId,
                    format,
                    repoArch,
                    publicationSequence: nextSequence,
                    source,
                    packageCount: memberRows.length,
                    unsignedEntrySha256: unsignedSha256,
                },
            });
            return inserted;
        });

        getMetrics().repoBuildDurationSeconds.observe(
            (
                Date.now() - startedAt
            ) / 1000,
            { format },
        );

        return {
            publicationId: publication.id,
            format,
            repoArch,
            publicationSequence: publication.publicationSequence,
            packageCount: publication.packageCount,
            unsignedEntrySha256: publication.unsignedEntrySha256,
        };
    } finally {
        await pgClient
            .query("SELECT pg_advisory_unlock(hashtext($1))", [advisoryKey])
            .catch(() => undefined);
        pgClient.release();
    }
}
