import { getDb } from "@/infrastructure/db";
import {
    buildProfiles,
    channels,
    organizations,
    projects,
    projectTargets,
} from "@/infrastructure/db/schema";
import { and, eq, or, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { organizationId, toolkitId } from "./fixtures";

export async function selectToolkit() {
    return getDb().transaction(async (tx) => {
        const [organization] = await tx
            .select({ id: organizations.id })
            .from(organizations)
            .where(eq(organizations.id, organizationId))
            .for("update");
        if (!organization) {
            return null;
        }
        const samples = await tx
            .select({ id: projects.id, linked: buildProfiles.projectId })
            .from(projects)
            .leftJoin(buildProfiles, eq(buildProfiles.projectId, projects.id))
            .where(
                and(
                    eq(projects.organizationId, organizationId),
                    or(eq(projects.id, toolkitId), sql`${projects.features}->>'preview' = 'demo'`),
                ),
            );
        const available = samples.find((sample) => !sample.linked);
        if (available) {
            return available.id;
        }
        if (samples.length >= 5) {
            return samples.find((sample) => sample.id === toolkitId)?.id ?? samples[0]!.id;
        }
        const projectId = randomUUID();
        const label = projectId.slice(0, 6);
        await tx.insert(projects).values({
            id: projectId,
            organizationId,
            name: `PCL 诊断工具箱（${label}）`,
            slug: `pcl-toolkit-${label}`,
            supportedLocales: ["zh-CN", "en-US"],
            defaultLocale: "zh-CN",
            features: { preview: "demo" },
        });
        await tx
            .insert(channels)
            .values({ organizationId, projectId, slug: "stable", name: "稳定版" });
        await tx.insert(projectTargets).values({
            organizationId,
            projectId,
            platform: "windows",
            arch: "x64",
            packageFormat: "portable",
            label: "Windows x64 便携版",
        });
        return projectId;
    });
}
