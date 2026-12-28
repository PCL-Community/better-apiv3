import { getDb } from "@/infrastructure/db";
import {
    distributionJobs,
    projectRepoConfigs,
    projectSparkleConfigs,
    projectTargets,
    signingKeys,
    storageMirrors,
} from "@/infrastructure/db/schema";
import { ApiError } from "@/infrastructure/http/errors";
import { requireActiveRepoOpenPgpKeys } from "@/modules/repositories/service";
import { requireActiveSparkleKeys } from "@/modules/sparkle/service";
import { and, eq, inArray } from "drizzle-orm";
import { isAbsolute } from "node:path";
import type { AutomationSettings } from "./protocol";

export async function listDistributionJobs(planId: string) {
    const rows = await getDb()
        .select()
        .from(distributionJobs)
        .where(eq(distributionJobs.planId, planId))
        .orderBy(distributionJobs.destination, distributionJobs.arch);
    return rows.map(({ destination, arch, state, error, publicationId, withdrawn }) => ({
        destination,
        arch: arch === "all" ? null : arch,
        state,
        error,
        publicationId,
        withdrawn,
    }));
}

export async function validateDistribution(projectId: string, settings: AutomationSettings) {
    const db = getDb();
    if (settings.mirrors) {
        const [mirror] = await db
            .select({ id: storageMirrors.id })
            .from(storageMirrors)
            .where(and(eq(storageMirrors.projectId, projectId), eq(storageMirrors.enabled, true)))
            .limit(1);
        if (!mirror) {
            throw ApiError.conflict("MIRROR_NOT_CONFIGURED", "请先在项目中启用至少一个镜像");
        }
    }
    if (!settings.repositories?.length && !settings.sparkle) {
        return;
    }
    if (!isAbsolute(process.env.APIV3_DISTRIBUTION_SIGNER ?? "")) {
        throw ApiError.conflict(
            "SIGNER_NOT_CONFIGURED",
            "尚未配置分发签名服务 APIV3_DISTRIBUTION_SIGNER",
        );
    }
    const targets = await db
        .select()
        .from(projectTargets)
        .where(
            and(
                eq(projectTargets.projectId, projectId),
                eq(projectTargets.delivery, "direct"),
                inArray(projectTargets.id, settings.targetIds),
            ),
        );
    for (const format of settings.repositories ?? []) {
        if (!targets.some((t) => t.platform === "linux")) {
            throw ApiError.conflict("REPOSITORY_TARGET_MISSING", "启用软件源需要 Linux 构建目标");
        }
        if (targets.some((t) => t.platform === "linux" && t.arch === "universal")) {
            throw ApiError.conflict(
                "REPOSITORY_ARCH_UNSUPPORTED",
                "Linux universal 不支持 DEB 或 RPM 软件源",
            );
        }
        const [config] = await db
            .select()
            .from(projectRepoConfigs)
            .where(
                and(
                    eq(projectRepoConfigs.projectId, projectId),
                    eq(projectRepoConfigs.format, format),
                ),
            );
        if (!config?.enabled) {
            throw ApiError.conflict(
                "REPO_NOT_CONFIGURED",
                `请先启用 ${format.toUpperCase()} 软件源`,
            );
        }
        await requireActiveRepoOpenPgpKeys(projectId, format);
        if (format === "rpm" && config.rpmRequirePackageSig) {
            const [key] = await db
                .select()
                .from(signingKeys)
                .where(
                    and(
                        eq(signingKeys.projectId, projectId),
                        eq(signingKeys.usage, "rpm_package"),
                        eq(signingKeys.state, "active"),
                    ),
                );
            if (!key?.publicKeyArmor) {
                throw ApiError.conflict("SIGNING_KEYS_MISSING", "需要登记 RPM 包签名公钥");
            }
        }
    }
    if (settings.sparkle) {
        if (!targets.some((t) => t.platform === "macos")) {
            throw ApiError.conflict("SPARKLE_TARGET_MISSING", "启用 Sparkle 需要 macOS 构建目标");
        }
        const [config] = await db
            .select()
            .from(projectSparkleConfigs)
            .where(eq(projectSparkleConfigs.projectId, projectId));
        if (!config?.enabled) {
            throw ApiError.conflict("SPARKLE_NOT_ENABLED", "请先在项目中启用 Sparkle");
        }
        await requireActiveSparkleKeys(projectId);
    }
}
