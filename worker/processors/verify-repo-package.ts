import { getDb } from "@/infrastructure/db";
import {
    automationFiles,
    automationPlans,
    projectRepoConfigs,
    projectTargets,
    repoPackages,
    signingKeys,
} from "@/infrastructure/db/schema";
import { detectRepoPackageFormat } from "@/infrastructure/storage/formats";
import { getStorageBucket, readObjectStream } from "@/infrastructure/storage/s3";
import { recordAudit } from "@/modules/audit/service";
import { inspectDebPackage, inspectRpmPackage } from "@/modules/repositories/package-inspector";
import { mapTargetToRepo } from "@/modules/repositories/service";
import { and, eq } from "drizzle-orm";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { JobError } from "../lib/errors";

export async function admitRepoPackage(input: {
    projectId: string;
    organizationId: string;
    releaseId: string;
    format: "apt" | "rpm";
    arch: "arm64" | "x64";
    sha256: string;
    size: number;
    objectKey: string;
}) {
    const db = getDb();
    const packageFormat = input.format === "apt" ? "deb" : "rpm";
    const target = {
        organizationId: input.organizationId,
        projectId: input.projectId,
        platform: "linux" as const,
        delivery: "package_repo" as const,
        arch: input.arch,
        packageFormat,
    };
    const { repoArch } = mapTargetToRepo(target);
    await db.insert(projectTargets).values(target).onConflictDoNothing();
    const [stored] = await db
        .select()
        .from(projectTargets)
        .where(
            and(
                eq(projectTargets.projectId, input.projectId),
                eq(projectTargets.platform, target.platform),
                eq(projectTargets.delivery, target.delivery),
                eq(projectTargets.arch, input.arch),
                eq(projectTargets.packageFormat, packageFormat),
            ),
        );
    if (!stored) {
        throw new Error("无法登记软件源目标");
    }
    const [pkg] = await db.transaction(async (tx) => {
        const [plan] = await tx
            .select({ state: automationPlans.state })
            .from(automationPlans)
            .where(eq(automationPlans.id, input.releaseId))
            .for("share");
        if (plan) {
            const [file] = await tx
                .select({ id: automationFiles.planId })
                .from(automationFiles)
                .where(
                    and(
                        eq(automationFiles.planId, input.releaseId),
                        eq(automationFiles.objectKey, input.objectKey),
                        eq(automationFiles.size, input.size),
                    ),
                );
            if (!file || !["building", "releasing"].includes(plan.state)) {
                throw new Error("软件包对应的构建已失效");
            }
        }
        await tx
            .insert(repoPackages)
            .values({
                organizationId: input.organizationId,
                projectId: input.projectId,
                releaseId: input.releaseId,
                targetId: stored.id,
                format: input.format,
                repoArch,
                fileName: `${input.sha256}.${packageFormat}`,
                objectKey: input.objectKey,
                declaredSha256: input.sha256,
                declaredSize: input.size,
                state: "verifying",
            })
            .onConflictDoNothing();
        return tx
            .select()
            .from(repoPackages)
            .where(
                and(
                    eq(repoPackages.releaseId, input.releaseId),
                    eq(repoPackages.targetId, stored.id),
                ),
            );
    });
    if (
        !pkg
        || pkg.objectKey !== input.objectKey
        || pkg.declaredSha256 !== input.sha256
        || pkg.declaredSize !== input.size
        || pkg.state === "retired"
    ) {
        throw new Error("软件包与已登记产物不一致");
    }
    if (pkg.state !== "verified") {
        await verifyPackage(pkg);
    }
    return pkg.id;
}

async function verifyPackage(pkg: typeof repoPackages.$inferSelect) {
    const db = getDb();
    const [config] = await db
        .select()
        .from(projectRepoConfigs)
        .where(
            and(
                eq(projectRepoConfigs.projectId, pkg.projectId),
                eq(projectRepoConfigs.format, pkg.format),
            ),
        );
    if (!config?.enabled || !pkg.objectKey || !["verifying", "rejected"].includes(pkg.state)) {
        throw new JobError("REPO_NOT_CONFIGURED", "软件源未启用或软件包不在待校验状态", false);
    }
    const workDir = await mkdtemp(join(tmpdir(), "apiv3-repoverify-"));
    const filePath = join(workDir, pkg.format === "apt" ? "package.deb" : "package.rpm");
    try {
        const stream = await readObjectStream({ bucket: getStorageBucket(), key: pkg.objectKey });
        const sha256 = createHash("sha256");
        const sha512 = createHash("sha512");
        let head = Buffer.alloc(0);
        let size = 0;
        await pipeline(
            Readable.fromWeb(stream as never),
            async function* (source: AsyncIterable<Uint8Array>) {
                for await (const chunk of source) {
                    size += chunk.byteLength;
                    if (size > pkg.declaredSize) {
                        throw new Error("软件包大小超过声明值");
                    }
                    if (head.length < 512) {
                        head = Buffer.concat([head, chunk.subarray(0, 512 - head.length)]);
                    }
                    sha256.update(chunk);
                    sha512.update(chunk);
                    yield chunk;
                }
            },
            createWriteStream(filePath),
        );
        if (
            size !== pkg.declaredSize
            || sha256.digest("hex") !== pkg.declaredSha256
            || detectRepoPackageFormat(pkg.fileName, head) !== pkg.format
        ) {
            throw new Error("软件包大小、摘要或格式与构建记录不符");
        }
        const args = { filePath, allowedPackageNames: config.allowedPackageNames };
        const inspected =
            pkg.format === "apt"
                ? await inspectDebPackage({
                      ...args,
                      expectedRepoArch: pkg.repoArch as "arm64" | "amd64",
                  })
                : await inspectRpmPackage({
                      ...args,
                      expectedRepoArch: pkg.repoArch as "x86_64" | "aarch64",
                      requirePackageSig: config.rpmRequirePackageSig,
                      trustedKeys: (
                          await db
                              .select()
                              .from(signingKeys)
                              .where(
                                  and(
                                      eq(signingKeys.projectId, pkg.projectId),
                                      eq(signingKeys.usage, "rpm_package"),
                                      eq(signingKeys.state, "active"),
                                  ),
                              )
                      ).flatMap((key) =>
                          key.publicKeyArmor
                              ? [
                                    {
                                        publicKeyArmor: key.publicKeyArmor,
                                        fingerprint: key.fingerprint,
                                    },
                                ]
                              : [],
                      ),
                  });
        const controlMetadata = {
            ...inspected.controlMetadata,
            sha512: sha512.digest("hex"),
            fileCount: inspected.fileCount,
            uncompressedBytes: inspected.uncompressedBytes,
        };
        await db.transaction(async (tx) => {
            const [saved] = await tx
                .update(repoPackages)
                .set({
                    state: "verified",
                    packageName: inspected.packageName,
                    packageVersion: inspected.packageVersion,
                    epoch: inspected.epoch,
                    releaseTag: inspected.releaseTag,
                    verifiedSha256: pkg.declaredSha256,
                    verifiedSize: size,
                    controlMetadata,
                    rpmSigFingerprints: inspected.rpmSigFingerprints,
                    verifiedAt: new Date(),
                    errorCode: null,
                })
                .where(and(eq(repoPackages.id, pkg.id), eq(repoPackages.state, pkg.state)))
                .returning({ id: repoPackages.id });
            if (!saved) {
                throw new Error("软件包对应的构建已失效");
            }
            await recordAudit(tx, {
                organizationId: pkg.organizationId,
                actorUserId: null,
                action: "repo_package.verified",
                targetType: "repo_package",
                targetId: pkg.id,
                metadata: {
                    projectId: pkg.projectId,
                    releaseId: pkg.releaseId,
                    targetId: pkg.targetId,
                    format: pkg.format,
                    packageName: inspected.packageName,
                    packageVersion: inspected.packageVersion,
                    repoArch: pkg.repoArch,
                    sha256: pkg.declaredSha256,
                    size,
                    rpmSigFingerprints: inspected.rpmSigFingerprints,
                },
            });
        });
    } catch (error) {
        await db
            .update(repoPackages)
            .set({
                state: "rejected",
                errorCode: "REPO_PACKAGE_VERIFICATION_FAILED",
            })
            .where(and(eq(repoPackages.id, pkg.id), eq(repoPackages.state, "verifying")));
        throw error;
    } finally {
        await rm(workDir, { recursive: true, force: true });
    }
}
