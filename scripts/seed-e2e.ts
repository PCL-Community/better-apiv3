import { E2E_ORGANIZATION_ID, E2E_PROJECT_ID, E2E_USER_ID } from "@/infrastructure/auth/e2e";
import { createDatabase, createPool } from "@/infrastructure/db";
import {
    announcements,
    announcementTranslations,
    buildProfiles,
    channels,
    lobbyServices,
    organizationMembers,
    organizations,
    projects,
    projectTargets,
    releaseDrafts,
    user,
} from "@/infrastructure/db/schema";
import { getTestDatabaseUrl } from "@/infrastructure/config";

async function seed(db: ReturnType<typeof createDatabase>): Promise<void> {
    await db
        .insert(user)
        .values({
            id: E2E_USER_ID,
            name: "E2E Owner",
            email: "e2e@example.com",
            emailVerified: true,
        })
        .onConflictDoUpdate({
            target: user.id,
            set: { name: "E2E Owner", email: "e2e@example.com" },
        });

    await db
        .insert(organizations)
        .values({
            id: E2E_ORGANIZATION_ID,
            slug: "e2e",
            name: "E2E Organization",
        })
        .onConflictDoUpdate({
            target: organizations.id,
            set: { slug: "e2e", name: "E2E Organization" },
        });

    await db
        .insert(organizationMembers)
        .values({
            organizationId: E2E_ORGANIZATION_ID,
            userId: E2E_USER_ID,
            role: "owner",
        })
        .onConflictDoUpdate({
            target: [organizationMembers.organizationId, organizationMembers.userId],
            set: { role: "owner", disabledAt: null },
        });

    await db
        .insert(projects)
        .values({
            id: E2E_PROJECT_ID,
            organizationId: E2E_ORGANIZATION_ID,
            slug: "pcl-ce",
            name: "E2E PCL CE",
            defaultLocale: "zh-CN",
            supportedLocales: ["zh-CN", "en-US"],
        })
        .onConflictDoNothing();

    await db
        .insert(channels)
        .values({
            id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
            organizationId: E2E_ORGANIZATION_ID,
            projectId: E2E_PROJECT_ID,
            slug: "stable",
            name: "稳定版",
        })
        .onConflictDoNothing();

    await db
        .insert(releaseDrafts)
        .values({
            id: "99999999-9999-4999-8999-999999999999",
            projectId: E2E_PROJECT_ID,
            version: "1.0.0",
            translations: { "zh-CN": "E2E 版本草稿" },
            channelId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
        })
        .onConflictDoNothing();

    await db
        .insert(announcements)
        .values({
            id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            organizationId: E2E_ORGANIZATION_ID,
            projectId: E2E_PROJECT_ID,
            state: "draft",
            sourceVersion: 1,
            rowVersion: 1,
            createdBy: E2E_USER_ID,
            pinned: false,
            scopeChannels: [],
            scopePlatforms: [],
            scopePackages: [],
        })
        .onConflictDoNothing();

    await db
        .insert(announcementTranslations)
        .values({
            announcementId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            locale: "zh-CN",
            title: "E2E 公告草稿",
            bodyMarkdown: "这是 **E2E** 公告草稿。",
            actions: [],
            sourceVersion: 1,
            reviewedAt: new Date(),
            createdBy: E2E_USER_ID,
        })
        .onConflictDoNothing();

    await db
        .insert(lobbyServices)
        .values({
            id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
            organizationId: E2E_ORGANIZATION_ID,
            projectId: E2E_PROJECT_ID,
            slug: "auth",
            name: "认证服务",
            critical: true,
            staleAfterSeconds: 90,
        })
        .onConflictDoNothing();

    await db
        .insert(projectTargets)
        .values({
            id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
            organizationId: E2E_ORGANIZATION_ID,
            projectId: E2E_PROJECT_ID,
            platform: "windows",
            arch: "x64",
            packageFormat: "portable",
            delivery: "direct",
            label: "Windows x64 便携版",
        })
        .onConflictDoNothing();

    await db
        .insert(buildProfiles)
        .values({
            projectId: E2E_PROJECT_ID,
            profile: {
                repository: "example/app",
                repositoryId: 12345,
                ref: "main",
                workflow: "build.yml",
                reusableWorkflows: [],
                github: false,
                sparkle: false,
                repositories: [],
                channels: { stable: "stable", nightly: "nightly" },
                commit: "a".repeat(40),
                versionFile: "metadata.json",
                basePointer: "/version/base",
                codePointer: "/version/code",
                baseline: { base: "1.0.0", code: 1 },
                targetIds: ["cccccccc-cccc-4ccc-8ccc-cccccccccccc"],
            },
        })
        .onConflictDoNothing();

    console.log("E2E seed complete");
}

async function main() {
    const pool = createPool(getTestDatabaseUrl());
    try {
        await seed(createDatabase(pool));
    } finally {
        await pool.end();
    }
}

main().catch((error) => {
    console.error(error);
    process.exit(1);
});
