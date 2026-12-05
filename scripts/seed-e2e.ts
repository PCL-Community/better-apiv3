import { E2E_ORGANIZATION_ID, E2E_PROJECT_ID, E2E_USER_ID } from "@/infrastructure/auth/e2e";
import { closeDatabase, getDb } from "@/infrastructure/db";
import {
    announcements,
    announcementTranslations,
    channels,
    channelSignatureRequirements,
    lobbyServices,
    organizationMembers,
    organizations,
    projects,
    projectTargets,
    releases,
    user,
} from "@/infrastructure/db/schema";

async function main(): Promise<void> {
    const db = getDb();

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
        .insert(channelSignatureRequirements)
        .values([
            {
                channelId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
                scheme: "ml-dsa-87",
                required: true,
                minKeyCount: 1,
            },
            {
                channelId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
                scheme: "rsa-4096",
                required: true,
                minKeyCount: 1,
            },
        ])
        .onConflictDoNothing();

    await db
        .insert(releases)
        .values({
            id: "99999999-9999-4999-8999-999999999999",
            organizationId: E2E_ORGANIZATION_ID,
            projectId: E2E_PROJECT_ID,
            version: "1.0.0",
            versionCode: 1,
            notes: "E2E 版本草稿",
            state: "draft",
            createdBy: E2E_USER_ID,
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
            patchSupported: true,
            label: "Windows x64 便携版",
        })
        .onConflictDoNothing();

    console.log("E2E seed complete");
    await closeDatabase();
}

main().catch(async (error) => {
    console.error(error);
    await closeDatabase();
    process.exit(1);
});
