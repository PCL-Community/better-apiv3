import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createTestAdminApp, jsonHeaders, makeSession } from "../helpers/app";
import {
    addAnnouncement,
    addChannel,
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
        const announcement = (await created.json()) as { id: string; rowVersion: number };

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
        const afterDefault = (await translated.json()) as { rowVersion: number };

        const published = await maintainerApp.request(
            `/api/v3/organizations/${ORG_ID}/projects/${project.id}/announcements/${announcement.id}/publish`,
            {
                method: "POST",
                headers: jsonHeaders,
                body: JSON.stringify({ rowVersion: afterDefault.rowVersion }),
            },
        );
        expect(published.status).toBe(200);
        const afterPublish = (await published.json()) as { rowVersion: number };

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

        const publicApp = (await import("@/server/public-app")).createPublicApp();
        const fallback = await publicApp.request(
            `/v3/${ORG_SLUG}/${PROJECT_SLUG}/announcements?locale=en-GB`,
        );
        expect(fallback.status).toBe(200);
        const fallbackBody = (await fallback.json()) as {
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

    it("uses custom project languages for authoring, negotiation and fallback", async () => {
        const app = createTestAdminApp(maintainerSession);
        const url = `/api/v3/organizations/${ORG_ID}/projects`;
        const created = await app.request(url, {
            method: "POST",
            headers: jsonHeaders,
            body: JSON.stringify({
                name: "Test",
                slug: PROJECT_SLUG,
                defaultLocale: "pt_br",
                supportedLocales: ["pt-BR", "pt-PT", "zh-Hant-HK", "ko", "de", "cs", "pl", "it"],
            }),
        });
        expect(created.status).toBe(201);
        const project = (await created.json()) as { id: string; defaultLocale: string };
        expect(project.defaultLocale).toBe("pt-BR");
        const item = await addAnnouncement({
            organizationId: ORG_ID,
            projectId: project.id,
            publishedAt: new Date(),
            state: "published",
        });
        const api = `${url}/${project.id}`;
        for (const locale of ["pt-BR", "pt-PT", "zh-Hant-HK"]) {
            const put = await app.request(
                `${api}/announcements/${item.id}/translations/${locale}`,
                {
                    method: "PUT",
                    headers: jsonHeaders,
                    body: JSON.stringify({ title: locale, bodyMarkdown: "Test", actions: [] }),
                },
            );
            expect(put.status).toBe(200);
        }
        const client = (await import("@/server/public-app")).createPublicApp();
        const path = `/v3/${ORG_SLUG}/${PROJECT_SLUG}/announcements/${item.id}`;
        const requested = await client.request(path, { headers: { "Accept-Language": "pt-PT" } });
        expect(await requested.json()).toMatchObject({
            locale: "pt-PT",
            title: "pt-PT",
            availableLocales: ["pt-BR", "pt-PT", "zh-Hant-HK"],
        });
        expect(await (await client.request(`${path}?locale=zh-Hant-HK`)).json()).toMatchObject({
            title: "zh-Hant-HK",
        });
        expect(await (await client.request(`${path}?locale=cs`)).json()).toMatchObject({
            locale: "pt-BR",
            fallbackUsed: true,
        });
        const change = (supportedLocales: string[]) =>
            app.request(api, {
                method: "PATCH",
                headers: jsonHeaders,
                body: JSON.stringify({ supportedLocales }),
            });
        expect((await change(["pt-BR", "pt_br"])).ok).toBe(false);
        expect((await change(["pt-BR", "pt-PT"])).status).toBe(409);
        expect((await change(["pt-BR", "pt-PT", "zh-Hant-HK"])).status).toBe(200);
        expect(await (await client.request(`${path}?locale=cs`)).json()).toMatchObject({
            requestedLocale: "cs",
            locale: "pt-BR",
            fallbackUsed: true,
        });
    });

    it("requires the current revision for draft deletion and keeps referenced channels", async () => {
        const project = await createProjectFixture();
        const scope = { organizationId: ORG_ID, projectId: project.id };
        await addChannel({ ...scope, slug: "stable" });
        const beta = await addChannel({ ...scope, slug: "beta" });
        const draft = await addAnnouncement({ ...scope, scopeChannels: ["beta"] });
        const app = createTestAdminApp(editorSession);
        const other = createTestAdminApp(maintainerSession);
        const root = `/api/v3/organizations/${ORG_ID}/projects/${project.id}`;
        const path = `${root}/announcements/${draft.id}`;
        const remove = (url: string) =>
            app.request(url, { method: "DELETE", headers: jsonHeaders });
        const channel = `${root}/channels/${beta.id}`;
        expect((await remove(channel)).status).toBe(409);
        const saved = await other.request(path, {
            method: "PATCH",
            headers: jsonHeaders,
            body: JSON.stringify({
                rowVersion: draft.rowVersion,
                translation: { locale: "zh-CN", title: "Updated", bodyMarkdown: "New" },
            }),
        });
        expect(saved.status).toBe(200);
        expect((await remove(path)).status).toBe(400);
        expect((await remove(`${path}?rowVersion=${draft.rowVersion}`)).status).toBe(409);
        expect(await (await app.request(path)).json()).toMatchObject({
            translations: [{ title: "Updated" }],
        });
        expect((await remove(`${path}?rowVersion=${draft.rowVersion + 1}`)).status).toBe(204);
        expect((await remove(channel)).status).toBe(204);
    });

    it("separates review changes from source edits and rebases versions on a new default", async () => {
        const app = createTestAdminApp(maintainerSession);
        const project = await createProjectFixture();
        const item = await addAnnouncement({ organizationId: ORG_ID, projectId: project.id });
        const actions = [{ label: "Help", url: "https://example.org/help" }];
        await addTranslation({ announcementId: item.id, locale: "zh-CN", actions });
        await addTranslation({ announcementId: item.id, locale: "en-US" });
        const projectPath = `/api/v3/organizations/${ORG_ID}/projects/${project.id}`;
        const path = `${projectPath}/announcements/${item.id}`;
        const patch = (url: string, data: object) =>
            app.request(url, {
                method: "PATCH",
                headers: jsonHeaders,
                body: JSON.stringify(data),
            });
        const translation = {
            locale: "zh-CN",
            title: "zh-CN",
            bodyMarkdown: "body",
            actions,
            reviewed: false,
        };
        const review = await patch(path, { rowVersion: 1, translation });
        expect(await review.json()).toMatchObject({ rowVersion: 2, sourceVersion: 1 });
        const edit = await patch(path, {
            rowVersion: 2,
            translation: { ...translation, title: "Change" },
        });
        expect(await edit.json()).toMatchObject({ rowVersion: 3, sourceVersion: 2 });
        expect((await patch(projectPath, { defaultLocale: "en-US" })).status).toBe(200);
        expect(await (await app.request(path)).json()).toMatchObject({
            rowVersion: 4,
            translations: expect.arrayContaining([
                expect.objectContaining({ locale: "zh-CN", stale: true }),
                expect.objectContaining({ locale: "en-US", stale: false }),
            ]),
        });
    });

    it("reselects regional translations for cached lists and details after locales move", async () => {
        const { updateProject } = await import("@/modules/projects/service");
        const { createPublicApp } = await import("@/server/public-app");
        const app = createPublicApp();
        const project = await createProject({
            organizationId: ORG_ID,
            slug: PROJECT_SLUG,
            supportedLocales: ["zh-CN", "en-GB", "en-US"],
        });
        const item = await addAnnouncement({
            organizationId: ORG_ID,
            projectId: project.id,
            state: "published",
            publishedAt: new Date(),
        });
        for (const locale of project.supportedLocales) {
            await addTranslation({ announcementId: item.id, locale });
        }
        const path = `/v3/${ORG_SLUG}/${PROJECT_SLUG}/announcements`;
        const urls = [path, `${path}/${item.id}`].map((url) => `${url}?locale=en-AU`);
        const original = await Promise.all(urls.map((url) => app.request(url)));
        await updateProject(
            MAINTAINER,
            ORG_ID,
            project.id,
            {
                supportedLocales: ["zh-CN", "en-US", "en-GB"],
            },
            null,
        );
        for (const [index, url] of urls.entries()) {
            expect(await original[index]!.text()).toContain('"locale":"en-GB"');
            const next = await app.request(url, {
                headers: { "if-none-match": original[index]!.headers.get("etag")! },
            });
            expect(next.status).toBe(200);
            expect(await next.text()).toContain('"locale":"en-US"');
        }
    });

    it("retains a published translation when editors delete both old languages after a default change", async () => {
        const app = createTestAdminApp(maintainerSession);
        const project = await createProjectFixture();
        const item = await addAnnouncement({
            organizationId: ORG_ID,
            projectId: project.id,
            state: "published",
            publishedAt: new Date(),
        });
        const locales = ["zh-CN", "en-US"];
        for (const locale of locales) {
            await addTranslation({ announcementId: item.id, locale });
        }
        const api = `/api/v3/organizations/${ORG_ID}/projects/${project.id}`;
        const change = await app.request(api, {
            method: "PATCH",
            headers: jsonHeaders,
            body: JSON.stringify({
                defaultLocale: "fr-CA",
                supportedLocales: [...locales, "fr-CA"],
            }),
        });
        expect(change.status).toBe(200);
        const deletes = await Promise.all(
            locales.map((locale) =>
                app.request(`${api}/announcements/${item.id}/translations/${locale}`, {
                    method: "DELETE",
                    headers: jsonHeaders,
                }),
            ),
        );
        expect(deletes.map((result) => result.status).sort()).toEqual([204, 409]);
        const client = (await import("@/server/public-app")).createPublicApp();
        const detail = await client.request(
            `/v3/${ORG_SLUG}/${PROJECT_SLUG}/announcements/${item.id}`,
        );
        expect(detail.status).toBe(200);
        expect(await detail.json()).toMatchObject({
            availableLocales: [locales[deletes.findIndex((result) => result.status === 409)]],
        });
    });

    it("never saves a translation and removes its project language concurrently", async () => {
        const app = createTestAdminApp(maintainerSession);
        const project = await createProjectFixture();
        const item = await addAnnouncement({ organizationId: ORG_ID, projectId: project.id });
        const api = `/api/v3/organizations/${ORG_ID}/projects/${project.id}`;
        const [edit, remove] = await Promise.all([
            app.request(`${api}/announcements/${item.id}/translations/en-US`, {
                method: "PUT",
                headers: jsonHeaders,
                body: JSON.stringify({ title: "English", bodyMarkdown: "Text", actions: [] }),
            }),
            app.request(api, {
                method: "PATCH",
                headers: jsonHeaders,
                body: JSON.stringify({ supportedLocales: ["zh-CN"] }),
            }),
        ]);
        expect([
            [200, 409],
            [400, 200],
        ]).toContainEqual([edit.status, remove.status]);
    });

    it("commits announcement content and settings under a single revision", async () => {
        const app = createTestAdminApp(editorSession);
        const project = await createProjectFixture();
        const item = await addAnnouncement({
            organizationId: ORG_ID,
            projectId: project.id,
            state: "published",
            publishedAt: new Date(),
        });
        await addTranslation({ announcementId: item.id, locale: "zh-CN", title: "原文" });
        const api = `/api/v3/organizations/${ORG_ID}/projects/${project.id}/announcements/${item.id}`;
        const patch = (bodyMarkdown: string) =>
            app.request(api, {
                method: "PATCH",
                headers: jsonHeaders,
                body: JSON.stringify({
                    rowVersion: item.rowVersion,
                    pinned: true,
                    translation: { locale: "zh-CN", title: "更新", bodyMarkdown },
                }),
            });
        expect((await patch(" ")).status).toBe(400);
        expect(await (await app.request(api)).json()).toMatchObject({
            rowVersion: item.rowVersion,
            pinned: false,
            translations: [{ title: "原文" }],
        });
        expect(await (await patch("新正文")).json()).toMatchObject({
            rowVersion: item.rowVersion + 1,
            sourceVersion: item.sourceVersion + 1,
            pinned: true,
            translations: [{ title: "更新", bodyMarkdown: "新正文" }],
        });
        expect((await patch("过期提交")).status).toBe(409);
    });

    it("guards removal of archived translations against concurrent edits", async () => {
        const app = createTestAdminApp(editorSession);
        const project = await createProjectFixture();
        const item = await addAnnouncement({
            organizationId: ORG_ID,
            projectId: project.id,
            state: "archived",
        });
        await addTranslation({ announcementId: item.id, locale: "en-US" });
        const api = `/api/v3/organizations/${ORG_ID}/projects/${project.id}/announcements/${item.id}`;
        const edit = await app.request(api, {
            method: "PATCH",
            headers: jsonHeaders,
            body: JSON.stringify({
                rowVersion: item.rowVersion,
                translation: { locale: "en-US", title: "Edit", bodyMarkdown: "New" },
            }),
        });
        const { rowVersion } = (await edit.json()) as { rowVersion: number };
        const remove = (revision: number) =>
            app.request(`${api}/translations/en-US?rowVersion=${revision}`, {
                method: "DELETE",
                headers: jsonHeaders,
            });
        expect((await remove(item.rowVersion)).status).toBe(409);
        expect((await remove(rowVersion)).status).toBe(204);
        expect(await (await app.request(api)).json()).toMatchObject({
            rowVersion: rowVersion + 1,
            translations: [],
        });
    });

    it("refuses to publish without a default translation", async () => {
        const project = await createProjectFixture();
        const editorApp = createTestAdminApp(editorSession);
        const maintainerApp = createTestAdminApp(maintainerSession);

        const created = await editorApp.request(
            `/api/v3/organizations/${ORG_ID}/projects/${project.id}/announcements`,
            { method: "POST", headers: jsonHeaders, body: JSON.stringify({}) },
        );
        const announcement = (await created.json()) as { id: string; rowVersion: number };

        const translated = await editorApp.request(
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

        const { rowVersion } = (await translated.json()) as { rowVersion: number };
        const publish = await maintainerApp.request(
            `/api/v3/organizations/${ORG_ID}/projects/${project.id}/announcements/${announcement.id}/publish`,
            {
                method: "POST",
                headers: jsonHeaders,
                body: JSON.stringify({ rowVersion }),
            },
        );
        expect(publish.status).toBe(422);
        expect(((await publish.json()) as { code: string }).code).toBe("DEFAULT_LOCALE_REQUIRED");
    });

    it("changes the public fallback immediately after the project default locale changes", async () => {
        const project = await createProjectFixture();
        const app = (await import("@/server/public-app")).createPublicApp();
        const url = `/v3/${ORG_SLUG}/${PROJECT_SLUG}/announcements`;
        const first = await app.request(url);
        expect(await first.json()).toMatchObject({ requestedLocale: "zh-CN" });

        const { updateProject } = await import("@/modules/projects/service");
        await updateProject(MAINTAINER, ORG_ID, project.id, { defaultLocale: "en-US" }, null);
        const next = await app.request(url, {
            headers: { "if-none-match": first.headers.get("etag")! },
        });
        expect(next.status).toBe(200);
        expect(await next.json()).toMatchObject({ requestedLocale: "en-US" });
    });

    it("revalidates cached lists and details at scheduled visibility boundaries", async () => {
        const project = await createProjectFixture();
        const startsAt = new Date("2026-05-01T12:00:00Z");
        const endsAt = new Date("2026-05-01T12:00:20Z");
        const announcement = await addAnnouncement({
            organizationId: ORG_ID,
            projectId: project.id,
            state: "published",
            publishedAt: new Date(startsAt.getTime() - 1000),
            startsAt,
            endsAt,
        });
        await addTranslation({ announcementId: announcement.id, locale: "zh-CN" });
        const app = (await import("@/server/public-app")).createPublicApp();
        const url = `/v3/${ORG_SLUG}/${PROJECT_SLUG}/announcements`;
        const detail = `${url}/${announcement.id}`;
        vi.useFakeTimers({ toFake: ["Date"] });
        try {
            vi.setSystemTime(startsAt.getTime() - 500);
            const before = await app.request(url);
            expect(before.headers.get("cache-control")).toBe("public, max-age=0, must-revalidate");
            expect(await before.json()).toMatchObject({ items: [] });
            expect((await app.request(detail)).status).toBe(404);

            vi.setSystemTime(startsAt);
            const visible = await app.request(url, {
                headers: { "if-none-match": before.headers.get("etag")! },
            });
            expect(visible.status).toBe(200);
            expect(await visible.json()).toMatchObject({ items: [{ id: announcement.id }] });
            const active = await app.request(detail);
            expect(active.headers.get("cache-control")).toBe("public, max-age=20, must-revalidate");
            const hash = createHash("sha256")
                .update(await active.text())
                .digest("hex");
            expect(active.headers.get("etag")).toBe(`"${hash}"`);

            vi.setSystemTime(endsAt);
            const requests = await Promise.all(Array.from({ length: 12 }, () => app.request(url)));
            for (const response of requests) {
                expect(await response.json()).toMatchObject({ items: [] });
            }
            expect(
                (await app.request(detail, { headers: { "if-none-match": `"${hash}"` } })).status,
            ).toBe(404);
        } finally {
            vi.useRealTimers();
        }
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

        const publicApp = (await import("@/server/public-app")).createPublicApp();
        const first = await publicApp.request(
            `/v3/${ORG_SLUG}/${PROJECT_SLUG}/announcements?platform=windows&limit=1`,
        );
        expect(first.status).toBe(200);
        const firstBody = (await first.json()) as {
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
        const secondBody = (await secondPage.json()) as {
            items: Array<{ id: string }>;
        };
        expect(secondBody.items[0]?.id).toBe(second.id);
    });
});
