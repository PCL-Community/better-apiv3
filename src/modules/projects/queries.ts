import type { Database } from "@/infrastructure/db";
import {
    announcements,
    announcementTranslations,
    channels,
    organizations,
    projects,
    projectTargets,
    releaseDrafts,
} from "@/infrastructure/db/schema";
import { and, desc, eq, inArray, sql } from "drizzle-orm";

export async function listProjects(db: Database, organizationId: string) {
    return db
        .select()
        .from(projects)
        .where(eq(projects.organizationId, organizationId))
        .orderBy(desc(projects.createdAt), desc(projects.id));
}

export async function getProject(
    db: Database,
    organizationId: string,
    projectId: string,
    lock?: "share" | "update",
) {
    const query = db
        .select()
        .from(projects)
        .where(and(eq(projects.organizationId, organizationId), eq(projects.id, projectId)))
        .limit(1);
    const [row] = await (lock ? query.for(lock) : query);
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
        .select({
            id: projects.id,
            defaultLocale: projects.defaultLocale,
            supportedLocales: projects.supportedLocales,
        })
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

export async function projectTranslationUsage(db: Database, projectId: string) {
    const [announcementsByLocale, drafts] = await Promise.all([
        db
            .select({
                locale: announcementTranslations.locale,
                id: announcements.id,
                title: announcementTranslations.title,
                state: announcements.state,
            })
            .from(announcementTranslations)
            .innerJoin(announcements, eq(announcementTranslations.announcementId, announcements.id))
            .where(eq(announcements.projectId, projectId))
            .orderBy(desc(announcements.updatedAt)),
        db
            .select({
                id: releaseDrafts.id,
                version: releaseDrafts.version,
                channel: channels.name,
                locales: sql<
                    string[]
                >`array(select jsonb_object_keys(${releaseDrafts.translations}))`,
            })
            .from(releaseDrafts)
            .innerJoin(channels, eq(releaseDrafts.channelId, channels.id))
            .where(eq(releaseDrafts.projectId, projectId))
            .orderBy(desc(releaseDrafts.updatedAt)),
    ]);
    return { announcements: announcementsByLocale, drafts };
}

export async function findLocaleInUse(db: Database, projectId: string, locales: string[]) {
    if (!locales.length) {
        return null;
    }
    const [row] = await db
        .select({ locale: announcementTranslations.locale })
        .from(announcementTranslations)
        .innerJoin(announcements, eq(announcementTranslations.announcementId, announcements.id))
        .where(
            and(
                eq(announcements.projectId, projectId),
                inArray(announcementTranslations.locale, locales),
            ),
        )
        .limit(1);
    return row?.locale ?? null;
}

export async function countProjectChannels(db: Database, projectId: string): Promise<number> {
    const [row] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(channels)
        .where(eq(channels.projectId, projectId));
    return row?.count ?? 0;
}
