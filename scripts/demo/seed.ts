import { closeDatabase, type Database, getDb } from "@/infrastructure/db";
import * as tables from "@/infrastructure/db/schema";
import type { BuildProfile } from "@/modules/automation/profile";
import { type AutomationSettings, settingsSchema, sha256 } from "@/modules/automation/protocol";
import { generateKeyPairSync, type KeyObject, randomUUID } from "node:crypto";
import { rename, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { seedReleases } from "./data/releases";
import {
    accessRules,
    announcements,
    audit,
    baseline,
    daysAgo,
    drafts,
    hoursAgo,
    members,
    mirrors,
    organizationId,
    owner,
    projectId,
    services,
    source,
    stamp,
    targets,
    tenant,
    toolkitId,
    versionPointers,
} from "./fixtures";
import { requireDemo } from "./guard";

type Writer = Pick<Database, "insert">;
type SigningKey = AutomationSettings["keys"][number];

async function seedOrganization(tx: Writer) {
    await tx.insert(tables.organizations).values({
        id: organizationId,
        slug: "pcl-lab",
        name: "PCL 社区 · 本机演示",
        ...stamp(280),
    });
    for (const [index, [id, name, role, alias]] of members.entries()) {
        const joined = stamp(255 - 17 * index);
        const created = stamp(276 - 17 * index);
        await tx.insert(tables.user).values({
            id, name, email: `${alias}@preview.invalid`, emailVerified: true, ...created,
        });
        await tx.insert(tables.account).values({
            id: randomUUID(),
            accountId: String(9042000000 + index),
            providerId: "github",
            userId: id,
            ...created,
        });
        await tx.insert(tables.organizationMembers).values({
            organizationId, userId: id, role,
            disabledAt: id === "preview-fang"
                ? daysAgo(10)
                : null,
            ...joined,
        });
        if (id !== owner) {
            await tx.insert(tables.auditLogs).values(
                audit("organization.member_added", "user", id, joined.createdAt, { role }),
            );
        }
    }
    await tx.insert(tables.accessRules).values(
        accessRules.map((rule, i) => (
            { ...rule, organizationId, ...stamp(93 - 8 * i) }
        )),
    );
}

async function seedProjects(tx: Writer) {
    await tx.insert(tables.projects).values([
        {
            id: projectId,
            organizationId,
            name: "PCL CE 启动器",
            slug: "pcl-ce",
            supportedLocales: ["zh-CN", "en-US", "zh-TW", "ja-JP"],
            ...stamp(211),
        },
        {
            id: toolkitId,
            organizationId,
            name: "PCL 诊断工具箱",
            slug: "pcl-toolkit",
            supportedLocales: ["zh-CN", "en-US"],
            features: { preview: "demo" },
            ...stamp(220),
        },
    ]);
    await tx.insert(tables.auditLogs).values(
        audit("project.created", "project", projectId, daysAgo(211), { slug: "pcl-ce" }),
    );
    await tx.insert(tables.channels).values({
        organizationId, projectId: toolkitId, slug: "stable", name: "稳定版", ...stamp(220),
    });
    await tx.insert(tables.projectTargets).values({
        organizationId,
        projectId: toolkitId,
        platform: "windows",
        arch: "x64",
        packageFormat: "portable",
        label: "Windows x64 便携版",
        createdAt: daysAgo(212),
    });
    const rows: tables.ProjectTarget[] = targets.map((
        [platform, arch, packageFormat, label],
        i,
    ) => (
        {
            ...tenant,
            id: randomUUID(),
            platform,
            arch,
            packageFormat,
            label,
            delivery: packageFormat === "deb" || packageFormat === "rpm"
                ? "package_repo"
                : "direct",
            createdAt: daysAgo(179 - i),
        }
    ));
    await tx.insert(tables.projectTargets).values(rows);
    return rows;
}

async function seedAnnouncements(tx: Writer) {
    const createdBy = "preview-zhou";
    for (const { daysAgo: age, startsInHours, endsInHours, translations, ...item } of
        announcements) {
        const id = randomUUID();
        const dates = stamp(age);
        const draft = item.state === "draft";
        await tx.insert(tables.announcements).values({
            ...tenant,
            ...item,
            ...dates,
            id,
            createdBy,
            publishedAt: draft
                ? null
                : dates.createdAt,
            startsAt: startsInHours === undefined
                ? null
                : hoursAgo(-startsInHours),
            endsAt: endsInHours === undefined
                ? null
                : hoursAgo(-endsInHours),
        });
        await tx.insert(tables.announcementTranslations).values(
            Object.entries(translations)
                .map(([locale, [title, bodyMarkdown]]) => (
                    {
                        announcementId: id,
                        locale,
                        title,
                        bodyMarkdown,
                        sourceVersion: 1,
                        reviewedAt: draft && locale !== "zh-CN"
                            ? null
                            : dates.createdAt,
                        createdBy,
                        ...dates,
                    }
                )),
        );
        const action = draft
            ? "created"
            : item.state;
        await tx.insert(tables.auditLogs).values(audit(
            `announcement.${action}`, "announcement", id, dates.updatedAt,
            { title: translations["zh-CN"][0] }, createdBy,
        ));
    }
}

async function seedServices(tx: Writer) {
    for (const [index, service] of services.entries()) {
        const serviceId = randomUUID();
        const dates = stamp(82 - 5 * index);
        const { name, slug } = service;
        await tx.insert(tables.lobbyServices)
            .values({ ...tenant, id: serviceId, ...service, ...dates });
        await tx.insert(tables.serviceCredentials).values({
            ...tenant,
            serviceId,
            tokenHash: sha256(randomUUID()),
            tokenPrefix: `demo_${slug}`,
            expiresAt: daysAgo(-80),
            createdAt: daysAgo(30),
            lastUsedAt: hoursAgo(0.003),
        });
        if (slug === "login") {
            await tx.insert(tables.serviceCredentials).values({
                ...tenant,
                serviceId,
                tokenHash: sha256(randomUUID()),
                tokenPrefix: "demo_old",
                createdAt: daysAgo(78),
                revokedAt: daysAgo(30),
                lastUsedAt: daysAgo(30),
            });
        }
        await tx.insert(tables.auditLogs).values(audit(
            "lobby.service_created", "lobby_service", serviceId, dates.createdAt,
            { name, slug }, "preview-wei",
        ));
    }
}

function publicKey(algorithm: SigningKey["algorithm"], key: KeyObject): SigningKey {
    const der = key.export({ format: "der", type: "spki" });
    return { algorithm, keyid: sha256(der), spkiBase64: der.toString("base64") };
}

async function seedSigningKeys(tx: Writer) {
    const keys = [
        publicKey("ml-dsa-87", generateKeyPairSync("ml-dsa-87").publicKey),
        publicKey(
            "rsa-4096-pss-sha512",
            generateKeyPairSync("rsa", { modulusLength: 4096 }).publicKey,
        ),
    ];
    for (const key of keys) {
        await tx.insert(tables.signingKeys).values({
            ...tenant,
            usage: "sparkle_feed",
            scheme: key.algorithm === "ml-dsa-87"
                ? "ml-dsa-87"
                : "rsa-4096",
            keyId: key.keyid,
            publicKeyDer: key.spkiBase64,
            fingerprint: key.keyid,
            validFrom: daysAgo(100),
            validTo: daysAgo(-265),
            createdBy: owner,
            ...stamp(100),
        });
    }
    const repoKeys = {
        apt_repo: sha256("preview-apt_repo0").slice(0, 40),
        rpm_repo: sha256("preview-rpm_repo1").slice(0, 40),
        rpm_package: sha256("preview-rpm_package2").slice(0, 40),
    };
    for (const [index, usage] of
        (
            ["apt_repo", "rpm_repo", "rpm_package", "apt_repo"] as const
        ).entries()) {
        const retired = index === 3;
        const keyId = retired
            ? sha256("preview-apt_repo3").slice(0, 40)
            : repoKeys[usage];
        await tx.insert(tables.signingKeys).values({
            ...tenant,
            usage,
            scheme: "openpgp-rsa4096",
            keyId,
            publicKeyDer: "",
            publicKeyArmor: "本机预览 · 演示指纹，仅供查看",
            fingerprint: keyId,
            state: retired
                ? "retired"
                : "active",
            validFrom: daysAgo(retired
                ? 188
                : 106),
            validTo: daysAgo(retired
                ? 96
                : -259),
            createdBy: owner,
            ...stamp(retired
                ? 188
                : 106),
        });
    }
    return { keys, repoKeys };
}

async function seedChannels(tx: Writer, keys: SigningKey[], direct: tables.ProjectTarget[]) {
    const targetIds = direct.map((target) => target.id);
    const profile: BuildProfile = {
        ...source,
        ...versionPointers,
        github: false,
        sparkle: true,
        channels: { stable: "stable", beta: "beta", nightly: "nightly" },
        repositories: ["apt", "rpm"],
        commit: sha256("preview-repository").slice(0, 40),
        targetIds,
        baseline,
    };
    await tx.insert(tables.buildProfiles).values({ projectId, profile });
    await tx.insert(tables.auditLogs)
        .values(audit("automation.import", "project", projectId, daysAgo(166), {
            repositoryId: source.repositoryId,
            commit: profile.commit,
        }));
    const approvalKey = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).publicKey
        .export({ format: "der", type: "spki" }).toString("base64");
    const channels = {
        stable: { id: randomUUID(), slug: "stable", name: "稳定版", revision: 29 },
        beta: { id: randomUUID(), slug: "beta", name: "测试版", revision: 46 },
        nightly: { id: randomUUID(), slug: "nightly", name: "每日构建", revision: 176 },
        canary: { id: randomUUID(), slug: "canary", name: "小范围试用", revision: 0 },
    };
    for (const channel of Object.values(channels)) {
        const { id, slug, name, revision } = channel;
        const dates = stamp(slug === "canary"
            ? 3
            : 168);
        await tx.insert(tables.channels).values({ ...tenant, ...channel, ...dates });
        await tx.insert(tables.auditLogs).values(
            audit("project.channel_created", "channel", id, dates.createdAt, { slug, name }),
        );
        if (slug === "canary") {
            continue;
        }
        const nightly = slug === "nightly";
        const settings = settingsSchema.parse({
            ...source,
            targetIds,
            baseline,
            epoch: 1,
            policyVersion: 1,
            lifetimeHours: 168,
            renewHours: 24,
            retention: nightly
                ? 10
                : 24,
            keys,
            approvalKeys: [approvalKey],
            signerTokenHashes: [sha256(randomUUID()), sha256(randomUUID())],
            repositories: nightly
                ? []
                : profile.repositories,
            sparkle: !nightly,
            mirrors: true,
            github: null,
            enabled: true,
            versionRule: nightly
                ? "custom"
                : slug === "beta"
                    ? "beta"
                    : "semver",
            schedule: nightly
                ? {
                    cron: "0 2 * * *",
                    timezone: "Asia/Shanghai",
                    suffix: "nightly", ...versionPointers,
                }
                : null,
        });
        await tx.insert(tables.automationChannels).values({
            channelId: id,
            settings,
            sequence: revision,
            nextCheck: nightly
                ? hoursAgo(-7)
                : null,
            paused: slug === "beta",
            updatedAt: daysAgo(5),
        });
        await tx.insert(tables.auditLogs).values(
            audit("automation.configure", "channel", id, daysAgo(156), { slug, enabled: true }),
        );
    }
    for (const { channel, version, translations, hoursAgo: age } of drafts) {
        await tx.insert(tables.releaseDrafts).values({
            projectId,
            channelId: channels[channel].id,
            version,
            translations,
            updatedAt: hoursAgo(age),
        });
    }
    return channels;
}

async function seedDestinations(tx: Writer) {
    await tx.insert(tables.projectSparkleConfigs).values({
        ...tenant,
        enabled: true,
        bundleIdentifier: "invalid.preview.pclce",
        feedTitle: "PCL CE for macOS",
        feedDescription: "适用于 Apple 芯片和 Intel 芯片的 PCL CE 桌面版更新。",
        defaultMinMacosVersion: "13.0",
        enclosureBaseUrl: "https://cdn.preview.invalid/macos",
        ...stamp(96),
    });
    for (const format of tables.repoFormatValues) {
        await tx.insert(tables.projectRepoConfigs).values({
            ...tenant,
            format,
            enabled: true,
            allowedPackageNames: ["pcl-ce", "pcl-ce-cli"],
            aptOrigin: "PCL Community",
            aptLabel: "PCL CE",
            aptValidUntilDays: 21,
            retentionDays: 60,
            maxVersionsPerChannel: 8,
            ...stamp(89),
        });
        await tx.insert(tables.auditLogs).values(
            audit(
                "repo.config_updated",
                "project",
                projectId,
                daysAgo(89),
                { format, enabled: true },
            ),
        );
    }
    const rows = await tx.insert(tables.storageMirrors).values(
        mirrors.map(({ slug, ...mirror }, i) => (
            {
                ...tenant,
                ...mirror,
                kind: slug === "de"
                    ? "ftp" as const
                    : "http" as const,
                endpoint: slug === "de"
                    ? "sftp://de.preview.invalid/files"
                    : null,
                publicBaseUrl: `https://${slug}.preview.invalid/download`,
                priority: (
                              i + 1
                          ) * 10,
                ...stamp(91 - 13 * i),
            }
        )),
    ).returning();
    await tx.insert(tables.auditLogs).values(rows.map(({ id, createdAt, name, groupName }) =>
        audit("storage_mirror.created", "storage_mirror", id, createdAt, { name, groupName }),
    ));
    return rows.filter((mirror) => mirror.enabled);
}

export async function seed() {
    requireDemo();
    await getDb().transaction(async (tx) => {
        const [existing] = await tx.select({ id: tables.user.id }).from(tables.user).limit(1);
        if (existing) {
            return;
        }
        await seedOrganization(tx);
        const targets = await seedProjects(tx);
        await seedAnnouncements(tx);
        await seedServices(tx);
        const { keys, repoKeys } = await seedSigningKeys(tx);
        const direct = targets.filter((target) => target.delivery === "direct");
        const channels = await seedChannels(tx, keys, direct);
        const mirrors = await seedDestinations(tx);
        const assets = await seedReleases(
            tx,
            { targets, direct, channels, keys, repoKeys, mirrors },
        );
        await writeFile("/demo/assets.json.tmp", JSON.stringify(assets));
        await rename("/demo/assets.json.tmp", "/demo/assets.json");
    });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    seed().finally(closeDatabase).catch((error) => {
        console.error(error.cause?.message ?? error.message);
        process.exitCode = 1;
    });
}
