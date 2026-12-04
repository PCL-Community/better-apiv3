import { beforeEach, describe, expect, it } from "vitest";

import { createTestAdminApp, jsonHeaders, makeSession } from "../helpers/app";
import {
    addAnnouncement,
    addMember,
    addTranslation,
    createOrganization,
    createProject,
    createUser,
    truncateAll,
} from "../helpers/db";

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const ORG_SLUG = "acme";
const PROJECT_SLUG = "pcl-ce";
const OWNER = "user_owner";
const EDITOR = "user_editor";
const MAINTAINER = "user_maintainer";

const editorSession = makeSession({
    userId: EDITOR,
    name: "Editor",
    email: "editor@example.com",
});
const maintainerSession = makeSession({
    userId: MAINTAINER,
    name: "Maintainer",
    email: "maintainer@example.com",
});

async function seed() {
    await createUser({ id: OWNER, name: "Owner", email: "owner@example.com" });
    await createUser({ id: EDITOR, name: "Editor", email: "editor@example.com" });
    await createUser({
        id: MAINTAINER,
        name: "Maintainer",
        email: "maintainer@example.com",
    });
    await createOrganization({ id: ORG_ID, slug: ORG_SLUG, name: "Acme" });
    await addMember({ organizationId: ORG_ID, userId: OWNER, role: "owner" });
    await addMember({ organizationId: ORG_ID, userId: EDITOR, role: "editor" });
    await addMember({ organizationId: ORG_ID, userId: MAINTAINER, role: "maintainer" });
}

async function createProjectFixture() {
    return createProject({
        organizationId: ORG_ID,
        slug: PROJECT_SLUG,
        supportedLocales: ["zh-CN", "en-US"],
    });
}

describe("announcements API", () => {
    beforeEach(async () => {
        await truncateAll();
        await seed();
    });

    it("publishes with a default translation and falls back by locale", async () => {
        const project = await createProjectFixture();
        const editorApp = createTestAdminApp(editorSession);
        const maintainerApp = createTestAdminApp(maintainerSession);

        const created = await editorApp.request(
            `/api/v3/organizations/${ORG_ID}/projects/${project.id}/announcements`,
            { method: "POST", headers: jsonHeaders, body: JSON.stringify({}) },
        );
        expect(created.status).toBe(201);
        const announcement = (
            await created.json()
        ) as { id: string; rowVersion: number };

        const translated = await editorApp.request(
            `/api/v3/organizations/${ORG_ID}/projects/${project.id}/announcements/${announcement.id}/translations/zh-CN`,
            {
                method: "PUT",
                headers: jsonHeaders,
                body: JSON.stringify({
                    title: "维护通知",
                    bodyMarkdown: "**今晚维护**",
                    actions: [],
                    reviewed: true,
                }),
            },
        );
        expect(translated.status).toBe(200);
        const afterDefault = (
            await translated.json()
        ) as { rowVersion: number };

        const published = await maintainerApp.request(
            `/api/v3/organizations/${ORG_ID}/projects/${project.id}/announcements/${announcement.id}/publish`,
            {
                method: "POST",
                headers: jsonHeaders,
                body: JSON.stringify({ rowVersion: afterDefault.rowVersion }),
            },
        );
        expect(published.status).toBe(200);
        const afterPublish = (
            await published.json()
        ) as { rowVersion: number };

        const english = await editorApp.request(
            `/api/v3/organizations/${ORG_ID}/projects/${project.id}/announcements/${announcement.id}/translations/en-US`,
            {
                method: "PUT",
                headers: jsonHeaders,
                body: JSON.stringify({
                    title: "Maintenance",
                    bodyMarkdown: "**Tonight**",
                    actions: [],
                    reviewed: true,
                }),
            },
        );
        expect(english.status).toBe(200);

        const publicApp = (
            await import("@/server/public-app")
        ).createPublicApp();
        const fallback = await publicApp.request(
            `/v3/${ORG_SLUG}/${PROJECT_SLUG}/announcements?locale=en-GB`,
        );
        expect(fallback.status).toBe(200);
        const fallbackBody = (
            await fallback.json()
        ) as {
            items: Array<{ locale: string; fallbackUsed: boolean; availableLocales: string[] }>;
        };
        expect(fallbackBody.items[0]?.locale).toBe("en-US");
        expect(fallbackBody.items[0]?.fallbackUsed).toBe(true);
        expect(fallbackBody.items[0]?.availableLocales).toEqual(["zh-CN", "en-US"]);

        const zhDetail = await publicApp.request(
            `/v3/${ORG_SLUG}/${PROJECT_SLUG}/announcements/${announcement.id}?locale=zh-TW`,
        );
        expect(zhDetail.status).toBe(200);
        expect(zhDetail.headers.get("content-language")).toBe("zh-CN");
        expect(zhDetail.headers.get("vary")).toContain("Accept-Language");

        expect(afterPublish.rowVersion).toBeGreaterThan(afterDefault.rowVersion);
    });

    it("refuses to publish without a default translation", async () => {
        const project = await createProjectFixture();
        const editorApp = createTestAdminApp(editorSession);
        const maintainerApp = createTestAdminApp(maintainerSession);

        const created = await editorApp.request(
            `/api/v3/organizations/${ORG_ID}/projects/${project.id}/announcements`,
            { method: "POST", headers: jsonHeaders, body: JSON.stringify({}) },
        );
        const announcement = (
            await created.json()
        ) as { id: string; rowVersion: number };

        await editorApp.request(
            `/api/v3/organizations/${ORG_ID}/projects/${project.id}/announcements/${announcement.id}/translations/en-US`,
            {
                method: "PUT",
                headers: jsonHeaders,
                body: JSON.stringify({
                    title: "English only",
                    bodyMarkdown: "body",
                    actions: [],
                    reviewed: true,
                }),
            },
        );

        const publish = await maintainerApp.request(
            `/api/v3/organizations/${ORG_ID}/projects/${project.id}/announcements/${announcement.id}/publish`,
            {
                method: "POST",
                headers: jsonHeaders,
                body: JSON.stringify({ rowVersion: announcement.rowVersion }),
            },
        );
        expect(publish.status).toBe(422);
        expect((
            (
                await publish.json()
            ) as { code: string }
        ).code).toBe("DEFAULT_LOCALE_REQUIRED");
    });

    it("filters by scope, paginates stably, and returns ETag/304", async () => {
        const project = await createProjectFixture();
        const base = new Date("2026-01-01T00:00:00.000Z");

        const linux = await addAnnouncement({
            organizationId: ORG_ID,
            projectId: project.id,
            state: "published",
            publishedAt: new Date(base.getTime() + 1000),
            scopePlatforms: ["linux"],
        });
        await addTranslation({ announcementId: linux.id, locale: "zh-CN", title: "Linux" });

        const second = await addAnnouncement({
            organizationId: ORG_ID,
            projectId: project.id,
            state: "published",
            publishedAt: new Date(base.getTime() + 2000),
        });
        await addTranslation({ announcementId: second.id, locale: "zh-CN", title: "Second" });

        const pinned = await addAnnouncement({
            organizationId: ORG_ID,
            projectId: project.id,
            state: "published",
            pinned: true,
            publishedAt: new Date(base.getTime() + 3000),
        });
        await addTranslation({ announcementId: pinned.id, locale: "zh-CN", title: "Pinned" });

        await addAnnouncement({
            organizationId: ORG_ID,
            projectId: project.id,
            state: "draft",
            publishedAt: new Date(base.getTime() + 4000),
        });

        const publicApp = (
            await import("@/server/public-app")
        ).createPublicApp();
        const first = await publicApp.request(
            `/v3/${ORG_SLUG}/${PROJECT_SLUG}/announcements?platform=windows&limit=1`,
        );
        expect(first.status).toBe(200);
        const firstBody = (
            await first.json()
        ) as {
            items: Array<{ id: string; title: string }>;
            nextCursor: string | null;
        };
        expect(firstBody.items[0]?.id).toBe(pinned.id);
        expect(firstBody.nextCursor).toBeTruthy();

        const etag = first.headers.get("etag");
        expect(etag).toBeTruthy();
        const cached = await publicApp.request(
            `/v3/${ORG_SLUG}/${PROJECT_SLUG}/announcements?platform=windows&limit=1`,
            { headers: { "if-none-match": etag! } },
        );
        expect(cached.status).toBe(304);

        const secondPage = await publicApp.request(
            `/v3/${ORG_SLUG}/${PROJECT_SLUG}/announcements?platform=windows&limit=1&cursor=${encodeURIComponent(
                firstBody.nextCursor!,
            )}`,
        );
        expect(secondPage.status).toBe(200);
        const secondBody = (
            await secondPage.json()
        ) as {
            items: Array<{ id: string }>;
        };
        expect(secondBody.items[0]?.id).toBe(second.id);
    });
});
