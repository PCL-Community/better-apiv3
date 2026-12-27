import type { Database } from "@/infrastructure/db";
import * as tables from "@/infrastructure/db/schema";
import {
    approvalSchema,
    type AutomationSettings,
    fileSchema,
    scheduledVersion,
    sha256,
} from "@/modules/automation/protocol";
import { mapTargetToRepo } from "@/modules/repositories/service";
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import {
    audit,
    baseline,
    daysAgo,
    hoursAgo,
    organizationId,
    projectId,
    source,
    tenant,
    type Version,
    versions,
} from "../fixtures";

type Writer = Pick<Database, "insert" | "update">;
type Assets = Record<string, { content: string; contentType: string }>;
type PackageIds = Record<tables.RepoFormat, string[]>;
type Project = {
    targets: tables.ProjectTarget[];
    direct: tables.ProjectTarget[];
    channels: Record<Version["channel"], Pick<tables.Channel, "id" | "revision">>;
    keys: AutomationSettings["keys"];
    repoKeys: Record<"apt_repo" | "rpm_repo" | "rpm_package", string>;
    mirrors: tables.StorageMirror[];
};

const stages: Record<Version["state"], tables.AutomationPlan["state"][]> = {
    published: ["queued", "building", "signing", "published"],
    cancelled: ["queued", "cancelled"],
    failed: ["queued", "building", "failed"],
    building: ["queued", "building"],
};

async function seedPlan(
    tx: Writer,
    project: Project,
    item: Version,
    index: number,
    stable: typeof baseline,
) {
    const { channel, current, state, hoursAgo: age, change, changeEn } = item;
    const { id: channelId, revision } = project.channels[channel];
    const id = randomUUID();
    const nightly = channel === "nightly";
    const published = state === "published";
    const failed = state === "failed";
    const commit = nightly
        ? item.commit
        : sha256(`pcl-ce-preview/${item.version}`).slice(0, 40);
    const { version, versionCode } = nightly
        ? scheduledVersion(stable, channel, commit)
        : item;
    const createdAt = hoursAgo(age);
    const updatedAt = hoursAgo(age - 0.1);
    const publishedAt = published
        ? updatedAt
        : null;
    const actor = nightly
        ? null
        : index % 2
            ? "preview-jun"
            : "preview-wei";
    const changes = "### 更新内容\n\n" + change + (
        version === "2.12.0"
            ? "\n\n- 下载中断后可从上次的位置继续。\n- 新增 Windows ARM64 便携版。\n- 改善高分辨率显示器上的图标清晰度。"
            : ""
    );
    const translations = { "zh-CN": changes, "en-US": "### What's new\n\n" + changeEn };
    const repositories = nightly
        ? []
        : ["apt", "rpm"];
    const approval = approvalSchema.parse({
        id,
        orgId: organizationId,
        projectId,
        project: "pcl-ce",
        channel,
        channelId,
        repository: source.repository,
        repositoryId: source.repositoryId,
        workflow: source.workflow,
        ref: source.ref,
        commit,
        version,
        versionCode,
        changes,
        translations,
        policyVersion: 1,
        epoch: 1,
        mode: nightly
            ? "scheduled"
            : "manual",
        publishGithub: false,
        targets: project.direct.map(({ platform, arch, packageFormat }) => (
            { platform, arch, packageFormat }
        )),
        sparkle: !nightly,
        mirrors: true,
        repositories,
        issuedAt: createdAt.toISOString(),
        expiresAt: hoursAgo(age - 12).toISOString(),
    });
    await tx.insert(tables.releases).values({
        ...tenant,
        id,
        version,
        versionCode,
        versionCommit: nightly
            ? commit
            : null,
        notes: changes,
        state: published
            ? "ready"
            : failed || state === "cancelled"
                ? "failed"
                : "processing",
        createdBy: actor,
        createdAt,
        updatedAt,
    });
    await tx.insert(tables.releaseNotes).values(
        Object.entries(translations)
            .map(([locale, notesMarkdown]) => (
                {
                    releaseId: id, locale, notesMarkdown, updatedBy: actor, createdAt, updatedAt,
                }
            )),
    );
    const signatures = published
        ? project.keys.map(({ keyid }) => (
            { keyid, sig: Buffer.from("local preview").toString("base64") }
        ))
        : [];
    const runId = state === "cancelled"
        ? null
        : 9123456780 + index;
    const error = failed
        ? "Linux ARM64 安装包未通过校验，文件大小与构建清单不一致。"
        : null;
    const head = published
        ? JSON.stringify({
            operation: current && channel === "beta"
                ? "pause"
                : "activate",
            sequence: revision,
            expiresAt: daysAgo(-5).toISOString(),
        })
        : null;
    await tx.insert(tables.automationPlans).values({
        id, channelId, state, revision: 1,
        approval: JSON.stringify(approval),
        approvedBy: actor,
        scheduledCommit: nightly
            ? commit
            : null,
        publishedAt, createdAt, head, signatures, runId, error,
    });
    if (current) {
        await tx.update(tables.automationChannels)
            .set({ currentId: id, lastCommit: commit, updatedAt })
            .where(eq(tables.automationChannels.channelId, channelId));
    }
    await tx.insert(tables.auditLogs).values(
        audit("automation.queued", "release", id, createdAt, { version, channel }, actor),
    );
    if (published) {
        await tx.insert(tables.auditLogs).values(
            audit(
                "distribution.activated",
                "release",
                id,
                updatedAt,
                { version, channel, repositories },
                actor,
            ),
        );
    }
    await tx.insert(tables.automationHistory).values(
        stages[state].map((stage, step) => (
            {
                planId: id,
                state: stage,
                buildNumber: 1,
                runId: step > 0
                    ? runId
                    : null,
                head: step >= 2
                    ? head
                    : null,
                signatures: step >= 2
                    ? signatures
                    : [],
                error: stage === "failed"
                    ? error
                    : null,
                recordedAt: hoursAgo(age - step * 0.03),
            }
        )),
    );
    return {
        ...item,
        id,
        channelId,
        index,
        version,
        versionCode,
        createdAt,
        updatedAt,
        publishedAt,
        actor,
        error,
        nightly,
        published,
        failed,
    };
}

type Plan = Awaited<ReturnType<typeof seedPlan>>;

async function seedFiles(tx: Writer, project: Project, plan: Plan) {
    const {
        id,
        channel,
        channelId,
        version,
        versionCode,
        index,
        createdAt,
        updatedAt,
        actor,
    } = plan;
    const packageIds: PackageIds = { apt: [], rpm: [] };
    for (const [n, target] of project.targets.entries()) {
        const { id: targetId, platform, arch, packageFormat, delivery } = target;
        if ((
                delivery === "package_repo" && plan.nightly
            ) || (
                plan.failed && n >= 4
            )) {
            continue;
        }
        const repo = delivery === "package_repo"
            ? mapTargetToRepo(target)
            : null;
        const sparkle = platform === "macos" && !plan.nightly;
        const format = platform === "linux"
            ? "tar_gz"
            : "zip";
        const extension = repo
            ? packageFormat
            : format === "tar_gz"
                ? "tar.gz"
                : "zip";
        const fileName = `PCL-CE-${version}-${platform}-${arch}.${extension}`;
        const objectKey = `releases/${channel}/${version}/${fileName}`;
        const digest = sha256(fileName);
        const size = 68154810 + (
            7 - n
        ) * 131892 + index * 19431;
        const metadata = fileSchema.parse({
            name: fileName,
            bytes: size,
            sha256: digest,
            publish: false,
            ...(
                repo
                    ? { repository: repo.format, arch }
                    : { target: { platform, arch, packageFormat, format } }
            ),
            ...(
                sparkle && {
                    sparkle,
                    arch,
                    sparkleVersion: String(versionCode),
                    sparkleSignature: Buffer.alloc(64).toString("base64"),
                }
            ),
        });
        await tx.insert(tables.automationFiles).values({
            planId: id,
            name: fileName,
            objectKey,
            size,
            metadata: JSON.stringify(metadata),
            token: sha256(randomUUID()),
            targetId: repo
                ? null
                : targetId,
        });
        if (!plan.published) {
            continue;
        }
        const file = {
            ...tenant,
            releaseId: id,
            targetId,
            fileName,
            objectKey,
            verifiedAt: updatedAt,
            createdAt,
            updatedAt,
        };
        if (repo) {
            const repoPackageId = randomUUID();
            const retired = version === "2.11.0";
            await tx.insert(tables.repoPackages).values({
                ...file,
                ...repo,
                id: repoPackageId,
                packageName: "pcl-ce",
                packageVersion: version.replace("-beta.", "~beta."),
                epoch: "0",
                releaseTag: "1",
                declaredSha256: digest,
                verifiedSha256: digest,
                declaredSize: size,
                verifiedSize: size,
                rpmSigFingerprints: repo.format === "rpm"
                    ? [project.repoKeys.rpm_package]
                    : [],
                state: retired
                    ? "retired"
                    : "verified",
                createdBy: actor,
            });
            packageIds[repo.format].push(repoPackageId);
            if (!retired) {
                await tx.insert(tables.channelRepoMemberships).values({
                    ...tenant,
                    channelId,
                    format: repo.format,
                    repoPackageId,
                    addedBy: actor,
                    addedAt: updatedAt,
                });
            }
            continue;
        }
        const artifactId = randomUUID();
        await tx.insert(tables.artifacts)
            .values({ ...file, id: artifactId, sha256: digest, size, format });
        if (sparkle) {
            await tx.insert(tables.sparkleArtifactMetadata).values({
                ...tenant,
                artifactId,
                sparkleVersion: String(versionCode),
                shortVersionString: version,
                minMacosVersion: "13.0",
                createdAt,
                updatedAt,
            });
        }
        await tx.insert(tables.objectMirrorStates).values(project.mirrors.map((mirror) => {
            const pending = plan.current && plan.nightly && !mirror.required && mirror.groupName
                            === "apac";
            return {
                ...tenant,
                objectKey,
                mirrorId: mirror.id,
                objectSize: size,
                objectSha256: digest,
                state: pending
                    ? "syncing" as const
                    : "ready" as const,
                remotePath: objectKey,
                remoteSize: pending
                    ? null
                    : size,
                remoteSha256: pending
                    ? null
                    : digest,
                verifiedAt: pending
                    ? null
                    : updatedAt,
                attempts: 1,
                updatedAt,
            };
        }));
    }
    await tx.insert(tables.distributionJobs).values({
        planId: id,
        destination: "mirrors",
        state: plan.published
            ? "active"
            : "pending",
        updatedAt,
    });
    return packageIds;
}

const repositories = [["apt", null], ["rpm", "x86_64"], ["rpm", "aarch64"]] as const;

async function seedRepositories(
    tx: Writer,
    project: Project,
    plan: Plan,
    packageIds: PackageIds,
    assets: Assets,
) {
    const {
        id,
        channelId,
        channel,
        version,
        versionCode,
        publishedAt,
        updatedAt,
        current,
        failed,
        error,
    } = plan;
    for (const [format, repoArch] of repositories) {
        const publicationId = randomUUID();
        const apt = format === "apt";
        const name = apt
            ? "Release"
            : "repomd.xml";
        const objectKey = `repos/${channel}/${version}/${format}/${repoArch ?? "all"}/${name}`;
        const content = apt
            ? `Origin: PCL Community (preview)\nLabel: PCL CE\nSuite: ${channel}\nArchitectures: amd64 arm64\nComponents: main\n`
            : `<?xml version="1.0"?><repomd xmlns="http://linux.duke.edu/metadata/repo"><revision>${versionCode}</revision></repomd>\n`;
        const contentType = apt
            ? "text/plain"
            : "application/xml";
        const checksum = sha256(content);
        assets[objectKey] = { content, contentType };
        await tx.insert(tables.repoPublications).values({
            ...tenant,
            id: publicationId,
            channelId,
            format,
            repoArch,
            publicationSequence: versionCode,
            source: "release",
            state: failed
                ? "rejected"
                : current
                    ? "verified"
                    : "superseded",
            unsignedEntryKey: objectKey,
            unsignedEntrySha256: checksum,
            signingKeyId: project.repoKeys[`${format}_repo`],
            validUntil: current
                ? daysAgo(-14)
                : hoursAgo(plan.hoursAgo - 72),
            packageCount: packageIds[format].length / (
                apt
                    ? 1
                    : 2
            ),
            createdBy: plan.actor,
            createdAt: plan.createdAt,
            verifiedAt: publishedAt,
            publishedAt,
            errorCode: failed
                ? "PACKAGE_INVALID"
                : null,
            errorMessage: error,
        });
        if (current) {
            await tx.insert(tables.channelRepoPointers).values({
                channelId, format, repoArchKey: repoArch ?? "__all__", publicationId, updatedAt,
            });
        }
        await tx.insert(tables.repoPublicationFiles).values({
            publicationId,
            logicalPath: apt
                ? "Release"
                : "repodata/repomd.xml",
            objectKey,
            sha256: checksum,
            size: Buffer.byteLength(content),
            contentType,
            isImmutable: false,
        });
        await tx.insert(tables.distributionJobs).values({
            planId: id,
            destination: format,
            arch: repoArch ?? "all",
            state: plan.published
                ? "active"
                : "failed",
            error,
            publicationId,
            packageIds: packageIds[format],
            updatedAt,
        });
    }
}

async function seedSparkle(tx: Writer, project: Project, plan: Plan, assets: Assets) {
    const target = project.direct.find((target) => target.platform === "macos");
    if (!target) {
        throw new Error("Demo Sparkle feed requires a macOS target.");
    }
    const {
        id,
        channelId,
        channel,
        version,
        versionCode,
        publishedAt,
        updatedAt,
        current,
        failed,
    } = plan;
    const targetId = target.id;
    const publicationId = randomUUID();
    const objectKey = `sparkle/${channel}/${version}/appcast.xml`;
    const content = [
        "<?xml version=\"1.0\" encoding=\"utf-8\"?>\n",
        "<rss xmlns:sparkle=\"http://www.andymatuschak.org/xml-namespaces/sparkle\" version=\"2.0\">",
        "<channel><title>PCL CE for macOS · 本机演示</title><item>",
        `<title>${version}</title><description>${plan.change}</description>`,
        `<sparkle:version>${versionCode}</sparkle:version>`,
        `<sparkle:shortVersionString>${version}</sparkle:shortVersionString>`,
        "</item></channel></rss>\n",
    ].join("");
    assets[objectKey] = { content, contentType: "application/xml" };
    await tx.insert(tables.sparklePublications).values({
        ...tenant,
        id: publicationId,
        channelId,
        targetId,
        releaseId: id,
        kind: "release",
        deploymentSequence: versionCode,
        publicationSequence: versionCode,
        objectKey,
        sha256: sha256(content),
        signaturePolicySnapshot: {
            requiredKeys: project.keys.map(({ keyid, algorithm }) => (
                { keyId: keyid, scheme: algorithm }
            )),
        },
        expiresAt: current
            ? daysAgo(-25)
            : hoursAgo(plan.hoursAgo - 21 * 24),
        state: failed
            ? "awaiting_signature"
            : current
                ? "verified"
                : "superseded",
        createdBy: plan.actor,
        createdAt: plan.createdAt,
        verifiedAt: publishedAt,
        publishedAt,
    });
    if (current) {
        await tx.insert(tables.channelSparklePointers)
            .values({ channelId, targetId, publicationId, updatedAt });
    }
    await tx.insert(tables.distributionJobs).values({
        planId: id,
        destination: "sparkle",
        arch: "universal",
        state: plan.published
            ? "active"
            : "pending",
        publicationId,
        updatedAt,
    });
}

export async function seedReleases(tx: Writer, project: Project) {
    const assets: Assets = {};
    let stable = baseline;
    for (const [index, item] of versions.entries()) {
        const plan = await seedPlan(tx, project, item, index, stable);
        if (plan.channel === "stable" && plan.published) {
            stable = { base: plan.version, code: plan.versionCode };
        }
        if (!plan.published && !plan.failed) {
            continue;
        }
        const packageIds = await seedFiles(tx, project, plan);
        if (!plan.nightly) {
            await seedRepositories(tx, project, plan, packageIds, assets);
            await seedSparkle(tx, project, plan, assets);
        }
    }
    return assets;
}
