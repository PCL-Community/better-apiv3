import { getDb } from "@/infrastructure/db";
import { releaseDrafts } from "@/infrastructure/db/schema";
import { distributionOverview, projectOverview } from "@/modules/projects/overview";
import { it, expect } from "vitest";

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

it("keeps project totals separate from recent rows and counts release drafts only for publishers", async () => {
    await truncateAll();
    const organizationId = crypto.randomUUID();
    await createOrganization({ id: organizationId, slug: "team", name: "Team" });
    for (const role of ["viewer", "maintainer"] as const) {
        await createUser({ id: role, name: role, email: role + "@example.test" });
        await addMember({ organizationId, userId: role, role });
    }
    const { id: projectId } = await createProject({
        organizationId,
        slug: "app",
        defaultLocale: "en-US",
        supportedLocales: ["en-US", "fr-CA"],
    });
    const scope = { organizationId, projectId };
    const channel = await addChannel({ ...scope, slug: "beta" });
    for (let i = 0; i < 5; i++) {
        const { id: announcementId } = await addAnnouncement(scope);
        await addTranslation({ announcementId, locale: "fr-CA", title: "Français" });
        await addTranslation({ announcementId, locale: "en-US", title: "English" });
    }
    await getDb()
        .insert(releaseDrafts)
        .values(
            Array.from({ length: 5 }, (_, i) => ({
                projectId,
                channelId: channel.id,
                version: "1.0." + i,
                translations: {},
                createdAt: new Date(1000 * i),
            })),
        );
    const details = await projectOverview("maintainer", organizationId, projectId);
    expect(details).toMatchObject({
        totalAnnouncements: 5,
        draftAnnouncements: 5,
        totalReleases: 5,
        pendingReleases: 5,
    });
    expect(details.announcements.map((a) => a.title)).toEqual(Array(4).fill("English"));
    expect(details.releases.map((r) => r.version)).toEqual(["1.0.4", "1.0.3", "1.0.2", "1.0.1"]);
    expect(await projectOverview("viewer", organizationId, projectId)).toMatchObject({
        releases: [],
        totalReleases: 0,
        pendingReleases: 0,
    });
    expect(
        await distributionOverview("viewer", organizationId, projectId, true, true),
    ).toMatchObject({ packages: [], publications: [] });
});
