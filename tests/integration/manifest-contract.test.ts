import { createPublicApp } from "@/server/public-app";
import { beforeEach, describe, expect, it } from "vitest";

import {
    addChannel,
    addMember,
    addTarget,
    createOrganization,
    createProject,
    createUser,
    truncateAll,
} from "../helpers/db";

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const ORG_SLUG = "acme";
const PROJECT_SLUG = "pcl-ce";
const OWNER = "user_owner";

async function seedProject() {
    await createUser({ id: OWNER, name: "Owner", email: "owner@example.com" });
    await createOrganization({ id: ORG_ID, slug: ORG_SLUG, name: "Acme" });
    await addMember({ organizationId: ORG_ID, userId: OWNER, role: "owner" });
    const project = await createProject({
        organizationId: ORG_ID,
        slug: PROJECT_SLUG,
        supportedLocales: ["zh-CN"],
    });
    await addChannel({
        organizationId: ORG_ID,
        projectId: project.id,
        slug: "stable",
        name: "稳定版",
    });
    await addTarget({
        organizationId: ORG_ID,
        projectId: project.id,
        platform: "windows",
        arch: "x64",
        packageFormat: "portable",
        delivery: "direct",
        label: "Windows x64 便携版",
    });
    return project;
}

describe("manifest contract", () => {
    beforeEach(async () => {
        await truncateAll();
    });

    it("returns NO_DEPLOYMENT for a valid target without a deployment", async () => {
        await seedProject();
        const app = createPublicApp();
        const response = await app.request(
            `/v3/${ORG_SLUG}/${PROJECT_SLUG}/updates/stable?platform=windows&arch=x64&package_format=portable`,
        );
        expect(response.status).toBe(404);
        expect(response.headers.get("content-type")).toContain("application/problem+json");
        const body = (
            await response.json()
        ) as { code: string };
        expect(body.code).toBe("NO_DEPLOYMENT");
    });

    it("validates the target query and rejects removed legacy package alias", async () => {
        await seedProject();
        const app = createPublicApp();
        const missingFormat = await app.request(
            `/v3/${ORG_SLUG}/${PROJECT_SLUG}/updates/stable?platform=windows&arch=x64`,
        );
        expect(missingFormat.status).toBe(400);

        const legacyAlias = await app.request(
            `/v3/${ORG_SLUG}/${PROJECT_SLUG}/updates/stable?platform=windows&arch=x64&package=portable`,
        );
        expect(legacyAlias.status).toBe(400);
    });

    it("returns MANIFEST_NOT_FOUND for an unknown manifest object", async () => {
        await seedProject();
        const app = createPublicApp();
        const response = await app.request(
            `/v3/${ORG_SLUG}/${PROJECT_SLUG}/manifests/${"a".repeat(64)}.json`,
        );
        expect(response.status).toBe(404);
        const body = (
            await response.json()
        ) as { code: string };
        expect(body.code).toBe("MANIFEST_NOT_FOUND");
    });

    it(
        "returns public project metadata with channels and targets and preserves CORS on 304",
        async () => {
            await seedProject();
            const app = createPublicApp();
            const response = await app.request(`/v3/${ORG_SLUG}/${PROJECT_SLUG}`, {
                headers: { origin: "https://example.com" },
            });
            expect(response.status).toBe(200);
            const body = (
                await response.json()
            ) as {
                organization: { slug: string };
                project: { slug: string };
                channels: Array<{ slug: string }>;
                targets: Array<{ packageFormat: string }>;
            };
            expect(body.organization.slug).toBe(ORG_SLUG);
            expect(body.project.slug).toBe(PROJECT_SLUG);
            expect(body.channels.map((item) => item.slug)).toEqual(["stable"]);
            expect(body.targets.map((item) => item.packageFormat)).toEqual(["portable"]);

            const etag = response.headers.get("etag");
            expect(etag).toBeTruthy();
            const cached = await app.request(`/v3/${ORG_SLUG}/${PROJECT_SLUG}`, {
                headers: {
                    origin: "https://example.com",
                    "if-none-match": etag!,
                },
            });
            expect(cached.status).toBe(304);
            expect(cached.headers.get("access-control-allow-origin")).toBe("*");
        },
    );

    it("hides missing projects with 404", async () => {
        const app = createPublicApp();
        const response = await app.request(`/v3/${ORG_SLUG}/missing`);
        expect(response.status).toBe(404);
        const body = (
            await response.json()
        ) as { code: string };
        expect(body.code).toBe("PROJECT_NOT_FOUND");
    });
});
