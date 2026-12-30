import { getDb } from "@/infrastructure/db";
import {
    automationPlans,
    organizations,
    projectRepoConfigs,
    repoPackages,
} from "@/infrastructure/db/schema";
import { getConfig, getEnv } from "@/infrastructure/config";
import { ApiError } from "@/infrastructure/http/errors";
import { repositorySource } from "@/modules/repositories/client-config";
import { repositoryTrust } from "@/modules/repositories/client-trust";
import { and, desc, eq, isNotNull } from "drizzle-orm";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { admitRepoPackage } from "../../../worker/processors/verify-repo-package";
import type { Approval } from "./protocol";
import type { planFiles } from "./signing";

const run = promisify(execFile);

export async function assertPackageUpgrade(format: "apt" | "rpm", current: string, next: string) {
    const options = { timeout: 5000, maxBuffer: 4096 };
    if (format === "apt") {
        try {
            await run("dpkg", ["--compare-versions", next, "gt", current], options);
            return;
        } catch (error) {
            if ((error as { code?: number }).code !== 1) {
                throw error;
            }
        }
    } else {
        const script = '%{lua:print(rpm.vercmp(os.getenv("NEXT_EVR"), os.getenv("CURRENT_EVR")))}';
        const { stdout } = await run(getConfig().tools.rpm, ["--eval", script], {
            ...options,
            env: { ...process.env, NEXT_EVR: next, CURRENT_EVR: current },
        });
        if (stdout.trim() === "1") {
            return;
        }
    }
    throw ApiError.conflict(
        "REPOSITORY_VERSION_ORDER",
        `${format.toUpperCase()} 软件包版本 ${next} 未高于 ${current}，请使用更高版本重新打包`,
    );
}

export async function describeRepositoryPackages(
    approval: Approval,
    files: Awaited<ReturnType<typeof planFiles>>,
) {
    const db = getDb();
    const [org] = await db
        .select({ slug: organizations.slug })
        .from(organizations)
        .where(eq(organizations.id, approval.orgId));
    if (!org) {
        throw new Error("组织不存在");
    }
    const base = `${getEnv().APP_ORIGIN.replace(/\/+$/, "")}/v3/${org.slug}/${approval.project}`;
    const result = [];
    for (const repository of approval.repositories ?? []) {
        const [config] = await db
            .select()
            .from(projectRepoConfigs)
            .where(
                and(
                    eq(projectRepoConfigs.projectId, approval.projectId),
                    eq(projectRepoConfigs.format, repository),
                ),
            );
        if (!config?.enabled) {
            throw new Error("软件源未启用");
        }
        const trust = await repositoryTrust(
            org.slug,
            approval.project,
            approval.projectId,
            repository,
        );
        const { baseUrl, channel, component, repoId } = repositorySource(
            base,
            approval.channel,
            repository,
            config.aptComponent,
        );
        for (const { meta, objectKey } of files) {
            if (meta.repository !== repository || !meta.arch || meta.arch === "universal") {
                continue;
            }
            const id = await admitRepoPackage({
                organizationId: approval.orgId,
                projectId: approval.projectId,
                releaseId: approval.id,
                format: repository,
                arch: meta.arch,
                sha256: meta.sha256,
                size: meta.bytes,
                objectKey,
            });
            const [pkg] = await db.select().from(repoPackages).where(eq(repoPackages.id, id));
            if (
                pkg?.state !== "verified"
                || !pkg.packageName
                || !pkg.packageVersion
                || !config.allowedPackageNames.includes(pkg.packageName)
                || pkg.verifiedSha256 !== meta.sha256
                || (repository === "rpm"
                    && config.rpmRequirePackageSig
                    && !pkg.rpmSigFingerprints?.some((fp) =>
                        trust.packageFingerprints.includes(fp.toUpperCase()),
                    ))
            ) {
                throw new Error("软件包的签名或元数据与当前软件源不匹配");
            }
            const [previous] = await db
                .select({ version: repoPackages.packageVersion })
                .from(repoPackages)
                .innerJoin(automationPlans, eq(automationPlans.id, repoPackages.releaseId))
                .where(
                    and(
                        eq(automationPlans.channelId, approval.channelId),
                        isNotNull(automationPlans.publishedAt),
                        eq(repoPackages.format, repository),
                        eq(repoPackages.repoArch, pkg.repoArch),
                        eq(repoPackages.packageName, pkg.packageName),
                    ),
                )
                .orderBy(desc(automationPlans.publishedAt))
                .limit(1);
            if (previous?.version) {
                await assertPackageUpgrade(repository, previous.version, pkg.packageVersion);
            }
            result.push({
                arch: meta.arch,
                repository,
                file: meta.name,
                sha256: meta.sha256,
                packageName: pkg.packageName,
                packageVersion: pkg.packageVersion,
                nativeArch: pkg.repoArch,
                baseUrl,
                channel,
                component,
                repoId,
                ...trust,
                requirePackageSig: repository === "rpm" && config.rpmRequirePackageSig,
            });
        }
    }
    return result;
}
