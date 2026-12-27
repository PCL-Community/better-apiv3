import { beforeEach, describe, expect, it } from "vitest";
import { createTestAdminApp, jsonHeaders, makeSession } from "../helpers/app";

import {
    addChannel,
    addMember,
    createOrganization,
    createProject,
    createUser,
    truncateAll,
} from "../helpers/db";

const ORG_ID = "33333333-3333-4333-8333-333333333333";
const PROJECT_ID = "44444444-4444-4444-8444-444444444444";
const CHANNEL = "ddddddee-dddd-4ddd-8ddd-dddddddddddd";
const OWNER = "release_owner";
const VIEWER = "release_viewer";
const ownerSession = makeSession({ userId: OWNER });
const viewerSession = makeSession({ userId: VIEWER });

async function seed() {
    await createUser({ id: OWNER, name: "Owner", email: "owner@example.com" });
    await createUser({ id: VIEWER, name: "Viewer", email: "viewer@example.com" });
    await createOrganization({ id: ORG_ID, slug: "release-org", name: "Release Org" });
    await addMember({ organizationId: ORG_ID, userId: OWNER, role: "owner" });
    await addMember({ organizationId: ORG_ID, userId: VIEWER, role: "viewer" });
    const project = await createProject({
        id: PROJECT_ID,
        organizationId: ORG_ID,
        slug: "release-project",
        name: "Release Project",
    });
    await addChannel({
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
        slug: "stable",
        id: CHANNEL,
    });
    return project;
}

describe("releases API", () => {
    beforeEach(async () => {
        await truncateAll();
        await seed();
    });

    const path = "/api/v3/organizations/" + ORG_ID + "/projects/" + PROJECT_ID
                 + "/automation/drafts";
    const draft = { version: "2.15.2", channelId: CHANNEL, translations: { "zh-CN": "第一版" } };

    function save(body: unknown, session = ownerSession) {
        return createTestAdminApp(session).request(path, {
            method: "POST",
            headers: jsonHeaders,
            body: JSON.stringify(body),
        });
    }

    it("uses optimistic revisions for drafts without consuming a version number", async () => {
        const created = await save(draft);
        expect(created.status).toBe(200);
        const { id, revision } = (
            await created.json()
        ) as { id: string; revision: number };
        const changed = await save({ ...draft, id, revision, translations: { "zh-CN": "第二版" } });
        expect(await changed.json()).toMatchObject({ id, revision: 2 });
        expect((
            await save({ ...draft, id, revision })
        ).status).toBe(409);
        const list = await createTestAdminApp(ownerSession).request(
            "/api/v3/organizations/" + ORG_ID + "/projects/" + PROJECT_ID + "/releases",
        );
        expect(await list.json()).toMatchObject({ items: [] });
        expect(
            (
                await createTestAdminApp(ownerSession).request(path + "/" + id + "?revision=1", {
                    method: "DELETE",
                    headers: jsonHeaders,
                })
            ).status,
        ).toBe(409);
    });
    it("keeps draft translations while a language is removed and later restored", async () => {
        const settings = `/api/v3/organizations/${ORG_ID}/projects/${PROJECT_ID}`;
        const locales = async (supportedLocales: string[]) => {
            const result = await createTestAdminApp(ownerSession).request(settings, {
                method: "PATCH", headers: jsonHeaders, body: JSON.stringify({ supportedLocales }),
            });
            expect(result.status).toBe(200);
        };
        await locales(["zh-CN", "en-US"]);
        const created = await save({
            ...draft,
            translations: { ...draft.translations, "en-US": "First" },
        });
        const { id, revision } = await created.json() as { id: string; revision: number };
        await locales(["zh-CN"]);
        const saved = await save({ ...draft, id, revision, translations: { "zh-CN": "第二版" } });
        expect(await saved.json()).toMatchObject({
            revision: 2, translations: { "zh-CN": "第二版", "en-US": "First" },
        });
        await locales(["zh-CN", "en-US"]);
        expect((
            await save({ ...draft, id, revision: 2, locales: ["zh-CN"] })
        ).status).toBe(400);
        const { draftsFor } = await import("@/modules/automation/drafts");
        const [restored] = await draftsFor(PROJECT_ID, id);
        expect(restored?.translations["en-US"]).toBe("First");
    });

    it("limits draft languages and disallows viewer edits", async () => {
        expect((
            await save(draft, viewerSession)
        ).status).toBe(403);
        expect((
            await save({ ...draft, translations: { fr: "..." } })
        ).status).toBe(400);
    });
});
