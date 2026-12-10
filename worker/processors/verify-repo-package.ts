import { getDb } from "@/infrastructure/db";
import {
    projectRepoConfigs,
    projectTargets,
    releases,
    repoPackages,
    signingKeys,
} from "@/infrastructure/db/schema";
import { detectRepoPackageFormat } from "@/infrastructure/storage/formats";
import { repoPackageKey } from "@/infrastructure/storage/keys";
import {
    copyObject,
    deleteObject,
    getStagingBucket,
    headObject,
    readObjectHead,
    readObjectStream,
} from "@/infrastructure/storage/s3";
import { recordAudit } from "@/modules/audit/service";
import { isCancellationRequested, updateJobProgress } from "@/modules/jobs/service";
import {
    inspectDebPackage,
    inspectRpmPackage,
    PackageInspectionError,
} from "@/modules/repositories/package-inspector";
import { and, eq, ne, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CancelledJobError, JobError } from "../lib/errors";
import type { WorkerJobContext } from "./verify-artifact";

async function rejectRepoPackage(
    id: string,
    code: string,
    stagingBucket: string,
    stagingKey: string,
): Promise<void> {
    await getDb()
        .update(repoPackages)
        .set({
            state: "rejected",
            errorCode: code,
            updatedAt: new Date(),
        })
        .where(eq(repoPackages.id, id));
    await deleteObject({ bucket: stagingBucket, key: stagingKey }).catch(() => undefined);
}

async function streamToFileAndHash(input: {
    stream: ReadableStream<Uint8Array>;
    filePath: string;
    expectedSize: number;
    onProgress?: (read: number) => void;
}): Promise<{ sha256: string; sha512: string; size: number }> {
    const sha256Hash = createHash("sha256");
    const sha512Hash = createHash("sha512");
    const writer = createWriteStream(input.filePath);
    let size = 0;
    let lastReported = 0;

    try {
        for await (const chunk of input.stream as unknown as AsyncIterable<Uint8Array>) {
            size += chunk.byteLength;
            if (size > input.expectedSize) {
                throw new PackageInspectionError(
                    "SIZE_MISMATCH",
                    "实际大小超过声明大小",
                );
            }
            sha256Hash.update(chunk);
            sha512Hash.update(chunk);
            if (!writer.write(chunk)) {
                await new Promise<void>((resolve, reject) => {
                    writer.once("drain", resolve);
                    writer.once("error", reject);
                });
            }
            if (input.onProgress && size - lastReported > 8 * 1024 * 1024) {
                lastReported = size;
                input.onProgress(size);
            }
        }
        await new Promise<void>((resolve, reject) => {
            writer.end((err?: Error | null) => {
                if (err) {
                    reject(err);
                } else {
                    resolve();
                }
            });
        });
    } catch (error) {
        writer.destroy();
        throw error;
    }

    input.onProgress?.(size);
    return {
        sha256: sha256Hash.digest("hex"),
        sha512: sha512Hash.digest("hex"),
        size,
    };
}

export async function processVerifyRepoPackage(
    context: WorkerJobContext,
): Promise<Record<string, unknown>> {
    const repoPackageId = String(context.payload.repoPackageId ?? "");
    if (!repoPackageId) {
        throw new JobError("JOB_PAYLOAD_INVALID", "任务缺少 repoPackageId", false);
    }

    const db = getDb();
    const [row] = await db
        .select({ pkg: repoPackages, target: projectTargets, release: releases })
        .from(repoPackages)
        .innerJoin(projectTargets, eq(repoPackages.targetId, projectTargets.id))
        .innerJoin(releases, eq(repoPackages.releaseId, releases.id))
        .where(
            and(
                eq(repoPackages.projectId, context.projectId),
                eq(repoPackages.id, repoPackageId),
            ),
        )
        .limit(1);
    if (!row) {
        throw new JobError("REPO_PACKAGE_NOT_FOUND", "仓库软件包不存在", false);
    }
    const { pkg, target, release } = row;
    if (pkg.state !== "verifying") {
        throw new JobError("REPO_PACKAGE_STATE_INVALID", "软件包不在待校验状态", false);
    }
    if (!pkg.stagingKey) {
        throw new JobError("ARTIFACT_STAGING_MISSING", "软件包缺少 staging 对象", false);
    }

    const [config] = await db
        .select()
        .from(projectRepoConfigs)
        .where(
            and(
                eq(projectRepoConfigs.projectId, pkg.projectId),
                eq(projectRepoConfigs.format, pkg.format),
            ),
        )
        .limit(1);
    if (!config || !config.enabled) {
        await rejectRepoPackage(pkg.id, "REPO_NOT_CONFIGURED", getStagingBucket(), pkg.stagingKey);
        throw new JobError("REPO_NOT_CONFIGURED", "软件仓库配置未启用", false);
    }

    const stagingBucket = getStagingBucket();
    if (await isCancellationRequested(context)) {
        await rejectRepoPackage(pkg.id, "JOB_CANCELLED", stagingBucket, pkg.stagingKey);
        throw new CancelledJobError();
    }

    await updateJobProgress({
        jobId: context.jobId,
        generation: context.generation,
        stage: "reading_format",
        progress: 5,
    });

    const head = await readObjectHead({
        bucket: stagingBucket,
        key: pkg.stagingKey,
        bytes: 512,
    });
    const detectedFormat = detectRepoPackageFormat(pkg.fileName, head);
    if (!detectedFormat || detectedFormat !== pkg.format) {
        await rejectRepoPackage(
            pkg.id,
            "REPO_PACKAGE_FORMAT_INVALID",
            stagingBucket,
            pkg.stagingKey,
        );
        throw new JobError(
            "REPO_PACKAGE_FORMAT_INVALID",
            "软件包魔数或扩展名与目标格式不匹配",
            false,
        );
    }

    const stagingInfo = await headObject({
        bucket: stagingBucket,
        key: pkg.stagingKey,
    });
    if (!stagingInfo) {
        throw new JobError("STAGING_OBJECT_MISSING", "staging 对象不存在", true);
    }
    if (stagingInfo.size !== pkg.declaredSize) {
        await rejectRepoPackage(pkg.id, "SIZE_MISMATCH", stagingBucket, pkg.stagingKey);
        throw new JobError("SIZE_MISMATCH", "实际大小与声明大小不一致", false);
    }

    const workDir = await mkdtemp(join(tmpdir(), "apiv3-repoverify-"));
    const localFilePath = join(workDir, pkg.fileName);

    try {
        await updateJobProgress({
            jobId: context.jobId,
            generation: context.generation,
            stage: "hashing",
            progress: 15,
        });

        const stream = await readObjectStream({
            bucket: stagingBucket,
            key: pkg.stagingKey,
        });
        let hashed: { sha256: string; sha512: string; size: number };
        try {
            hashed = await streamToFileAndHash({
                stream,
                filePath: localFilePath,
                expectedSize: pkg.declaredSize,
                onProgress: (read) => {
                    const percent = 15 + Math.min(
                        50,
                        Math.floor((
                                       read / pkg.declaredSize
                                   ) * 50),
                    );
                    void updateJobProgress({
                        jobId: context.jobId,
                        generation: context.generation,
                        stage: "hashing",
                        progress: percent,
                    }).catch(() => undefined);
                },
            });
        } catch (error) {
            if (error instanceof PackageInspectionError) {
                await rejectRepoPackage(pkg.id, error.code, stagingBucket, pkg.stagingKey);
                throw new JobError(error.code, error.message, false);
            }
            throw error;
        }

        if (hashed.size !== pkg.declaredSize) {
            await rejectRepoPackage(pkg.id, "SIZE_MISMATCH", stagingBucket, pkg.stagingKey);
            throw new JobError("SIZE_MISMATCH", "实际大小与声明大小不一致", false);
        }
        if (hashed.sha256 !== pkg.declaredSha256) {
            await rejectRepoPackage(pkg.id, "HASH_MISMATCH", stagingBucket, pkg.stagingKey);
            throw new JobError("HASH_MISMATCH", "SHA-256 与声明不一致", false);
        }

        if (await isCancellationRequested(context)) {
            await rejectRepoPackage(pkg.id, "JOB_CANCELLED", stagingBucket, pkg.stagingKey);
            throw new CancelledJobError();
        }

        await updateJobProgress({
            jobId: context.jobId,
            generation: context.generation,
            stage: "inspecting_package",
            progress: 70,
        });

        let inspected;
        try {
            if (pkg.format === "apt") {
                inspected = await inspectDebPackage({
                    filePath: localFilePath,
                    expectedRepoArch: pkg.repoArch as "amd64" | "arm64",
                    allowedPackageNames: config.allowedPackageNames,
                });
            } else {
                const rpmPackageKeys = await db
                    .select({
                        fingerprint: signingKeys.fingerprint,
                        publicKeyArmor: signingKeys.publicKeyArmor,
                    })
                    .from(signingKeys)
                    .where(
                        and(
                            eq(signingKeys.projectId, pkg.projectId),
                            eq(signingKeys.usage, "rpm_package"),
                            eq(signingKeys.state, "active"),
                        ),
                    );
                const trustedKeys = rpmPackageKeys.filter(
                    (k): k is { fingerprint: string; publicKeyArmor: string } =>
                        typeof k.publicKeyArmor === "string" && k.publicKeyArmor.length > 0,
                );
                inspected = await inspectRpmPackage({
                    filePath: localFilePath,
                    expectedRepoArch: pkg.repoArch as "x86_64" | "aarch64",
                    allowedPackageNames: config.allowedPackageNames,
                    trustedKeys,
                    requirePackageSig: config.rpmRequirePackageSig,
                });
            }
        } catch (error) {
            if (error instanceof PackageInspectionError) {
                await rejectRepoPackage(pkg.id, error.code, stagingBucket, pkg.stagingKey);
                throw new JobError(error.code, error.message, false);
            }
            throw error;
        }

        const [nevraConflict] = await db
            .select({ id: repoPackages.id })
            .from(repoPackages)
            .where(
                and(
                    eq(repoPackages.projectId, pkg.projectId),
                    eq(repoPackages.format, pkg.format),
                    eq(repoPackages.packageName, inspected.packageName),
                    eq(repoPackages.packageVersion, inspected.packageVersion),
                    eq(repoPackages.repoArch, pkg.repoArch),
                    ne(repoPackages.id, pkg.id),
                    sql`${repoPackages.state}
                    IN ('verified', 'retired')`,
                ),
            )
            .limit(1);
        if (nevraConflict) {
            await rejectRepoPackage(
                pkg.id,
                "REPO_PACKAGE_NEVRA_CONFLICT",
                stagingBucket,
                pkg.stagingKey,
            );
            throw new JobError(
                "REPO_PACKAGE_NEVRA_CONFLICT",
                `软件包 ${inspected.packageName} ${inspected.packageVersion} (${pkg.repoArch}) 已存在`,
                false,
            );
        }

        await updateJobProgress({
            jobId: context.jobId,
            generation: context.generation,
            stage: "promoting",
            progress: 90,
        });

        const objectKey = repoPackageKey({
            projectId: pkg.projectId,
            format: pkg.format,
            sha256: hashed.sha256,
            fileName: pkg.fileName,
        });
        const existing = await headObject({ key: objectKey });
        if (existing && existing.size !== hashed.size) {
            await rejectRepoPackage(
                pkg.id,
                "PUBLISHED_OBJECT_CONFLICT",
                stagingBucket,
                pkg.stagingKey,
            );
            throw new JobError(
                "PUBLISHED_OBJECT_CONFLICT",
                "发布区已有同名但大小不同的对象",
                false,
            );
        }
        if (!existing) {
            await copyObject({
                sourceBucket: stagingBucket,
                sourceKey: pkg.stagingKey,
                destinationKey: objectKey,
                contentType: "application/octet-stream",
                contentDisposition: "attachment",
                cacheControl: "public, max-age=31536000, immutable",
                copySourceIfMatch: stagingInfo.etag ?? undefined,
            });
        }

        const now = new Date();
        const controlMetadata = {
            ...inspected.controlMetadata,
            sha512: hashed.sha512,
            fileCount: inspected.fileCount,
            uncompressedBytes: inspected.uncompressedBytes,
        };

        await db.transaction(async (tx) => {
            await tx
                .update(repoPackages)
                .set({
                    state: "verified",
                    objectKey,
                    packageName: inspected.packageName,
                    packageVersion: inspected.packageVersion,
                    epoch: inspected.epoch,
                    releaseTag: inspected.releaseTag,
                    verifiedSha256: hashed.sha256,
                    verifiedSize: hashed.size,
                    controlMetadata,
                    rpmSigFingerprints: inspected.rpmSigFingerprints,
                    verifiedAt: now,
                    errorCode: null,
                    updatedAt: now,
                })
                .where(eq(repoPackages.id, pkg.id));

            await recordAudit(tx, {
                organizationId: pkg.organizationId,
                actorUserId: null,
                action: "repo_package.verified",
                targetType: "repo_package",
                targetId: pkg.id,
                metadata: {
                    projectId: pkg.projectId,
                    releaseId: release.id,
                    targetId: target.id,
                    format: pkg.format,
                    packageName: inspected.packageName,
                    packageVersion: inspected.packageVersion,
                    repoArch: pkg.repoArch,
                    sha256: hashed.sha256,
                    size: hashed.size,
                    rpmSigFingerprints: inspected.rpmSigFingerprints,
                },
            });
        });

        await deleteObject({ bucket: stagingBucket, key: pkg.stagingKey }).catch(() => undefined);

        return {
            repoPackageId: pkg.id,
            objectKey,
            sha256: hashed.sha256,
            size: hashed.size,
            packageName: inspected.packageName,
            packageVersion: inspected.packageVersion,
        };
    } finally {
        await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
}
