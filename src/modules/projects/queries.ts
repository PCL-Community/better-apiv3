import type { Database } from "@/infrastructure/db";
import {
    announcements,
    announcementTranslations,
    channels,
    organizations,
    projects,
    projectTargets,
} from "@/infrastructure/db/schema";
import { and, desc, eq, sql } from "drizzle-orm";

export async function listProjects(db: Database, organizationId: string) {
    return db
        .select()
        .from(projects)
        .where(eq(projects.organizationId, organizationId))
        .orderBy(desc(projects.createdAt), desc(projects.id));
}

export async function getProject(db: Database, organizationId: string, projectId: string) {
    const [row] = await db
        .select()
        .from(projects)
        .where(and(eq(projects.organizationId, organizationId), eq(projects.id, projectId)))
        .limit(1);
    return row ?? null;
}

export async function getPublicProjectBySlugs(db: Database, orgSlug: string, projectSlug: string) {
    const [row] = await db
        .select({ project: projects, organization: organizations })
        .from(projects)
        .innerJoin(organizations, eq(projects.organizationId, organizations.id))
        .where(
            and(
                eq(organizations.slug, orgSlug),
                eq(projects.slug, projectSlug),
                eq(projects.visibility, "public"),
            ),
        )
        .limit(1);
    return row ?? null;
}

export async function getProjectBySlugs(db: Database, orgSlug: string, projectSlug: string) {
    const [row] = await db
        .select({ id: projects.id, defaultLocale: projects.defaultLocale })
        .from(projects)
        .innerJoin(organizations, eq(projects.organizationId, organizations.id))
        .where(and(
            eq(organizations.slug, orgSlug),
            eq(projects.slug, projectSlug),
            eq(projects.visibility, "public"),
        ))
        .limit(1);
    return row ?? null;
}

export async function listTargets(db: Database, projectId: string) {
    return db
        .select()
        .from(projectTargets)
        .where(eq(projectTargets.projectId, projectId))
        .orderBy(projectTargets.platform, projectTargets.arch, projectTargets.packageFormat);
}

export async function getTarget(db: Database, projectId: string, targetId: string) {
    const [row] = await db
        .select()
        .from(projectTargets)
        .where(and(eq(projectTargets.projectId, projectId), eq(projectTargets.id, targetId)))
        .limit(1);
    return row ?? null;
}

export async function listChannels(db: Database, projectId: string) {
    return db
        .select()
        .from(channels)
        .where(eq(channels.projectId, projectId))
        .orderBy(channels.createdAt, channels.id);
}

export async function getChannel(db: Database, projectId: string, channelId: string) {
    const [row] = await db
        .select()
        .from(channels)
        .where(and(eq(channels.projectId, projectId), eq(channels.id, channelId)))
        .limit(1);
    return row ?? null;
}

export async function hasTranslationForLocale(
    db: Database,
    projectId: string,
    locale: string,
): Promise<boolean> {
    const [row] = await db
        .select({ id: announcementTranslations.announcementId })
        .from(announcementTranslations)
        .innerJoin(announcements, eq(announcementTranslations.announcementId, announcements.id))
        .where(and(
            eq(announcements.projectId, projectId),
            eq(announcementTranslations.locale, locale),
        ))
        .limit(1);
    return Boolean(row);
}

export async function countProjectChannels(db: Database, projectId: string): Promise<number> {
    const [row] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(channels)
        .where(eq(channels.projectId, projectId));
    return row?.count ?? 0;
}
