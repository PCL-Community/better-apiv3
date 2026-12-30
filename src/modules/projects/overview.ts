import { getDb } from "@/infrastructure/db";
import {
    announcements,
    announcementTranslations,
    automationFiles as files,
    automationPlans as plans,
    channels,
    releaseDrafts as drafts,
    releases,
    repoPackages,
    repoPublications,
    signingKeys,
    sparklePublications,
    storageMirrors,
} from "@/infrastructure/db/schema";
import { hasRequiredRole } from "@/modules/access/roles";
import { and, count, desc, eq, sql } from "drizzle-orm";
import { requireProjectRole } from "./service";

const shown = 4;

export async function projectOverview(userId: string, orgId: string, projectId: string) {
    const { project, role } = await requireProjectRole(userId, orgId, projectId, "viewer");
    const db = getDb();
    const latest = db
        .selectDistinctOn([plans.channelId], { state: plans.state })
        .from(plans)
        .innerJoin(releases, eq(plans.id, releases.id))
        .where(eq(releases.projectId, projectId))
        .orderBy(plans.channelId, desc(plans.createdAt), desc(plans.id))
        .as("latest");
    const [
        statistics,
        failed,
        recentPlans,
        recentDrafts,
        recentAnnouncements,
        activeKeys,
        mirrors,
    ] = await Promise.all([
        db
            .select({
                total: sql<number>`count(distinct ${plans.id})::int`,
                ready: sql<number>`(count(distinct ${plans.id}) filter (where ${plans.state}='published'))::int`,
                artifacts: count(files.planId),
                verified: sql<number>`(count(${files.planId}) filter (where ${plans.state}='published'))::int`,
            })
            .from(plans)
            .innerJoin(releases, eq(plans.id, releases.id))
            .leftJoin(files, eq(files.planId, plans.id))
            .where(eq(releases.projectId, projectId)),
        db.select({ total: count() }).from(latest).where(eq(latest.state, "failed")),
        db
            .select({
                id: plans.id,
                createdAt: plans.createdAt,
                version: releases.version,
                versionCode: releases.versionCode,
                channelName: channels.name,
                state: plans.state,
                fileCount: sql<number>`(select count(*)::int from ${files} where ${files.planId} = ${plans.id})`,
            })
            .from(plans)
            .innerJoin(releases, eq(plans.id, releases.id))
            .innerJoin(channels, eq(channels.id, plans.channelId))
            .where(eq(releases.projectId, projectId))
            .orderBy(desc(plans.createdAt), desc(plans.id))
            .limit(shown),
        hasRequiredRole(role, "maintainer")
            ? db
                  .select({
                      id: drafts.id,
                      createdAt: drafts.createdAt,
                      version: drafts.version,
                      channelName: channels.name,
                      total: sql<number>`(count(*) over())::int`,
                  })
                  .from(drafts)
                  .innerJoin(channels, eq(channels.id, drafts.channelId))
                  .where(eq(drafts.projectId, projectId))
                  .orderBy(desc(drafts.createdAt), desc(drafts.id))
                  .limit(shown)
            : [],
        db
            .select({
                id: announcements.id,
                state: announcements.state,
                title: announcementTranslations.title,
                total: sql<number>`(count(*) over())::int`,
                published: sql<number>`(count(*) filter (where ${announcements.state}='published') over())::int`,
                drafts: sql<number>`(count(*) filter (where ${announcements.state}='draft') over())::int`,
            })
            .from(announcements)
            .leftJoin(
                announcementTranslations,
                and(
                    eq(announcements.id, announcementTranslations.announcementId),
                    eq(announcementTranslations.locale, project.defaultLocale),
                ),
            )
            .where(eq(announcements.projectId, projectId))
            .orderBy(desc(announcements.createdAt), desc(announcements.id))
            .limit(shown),
        db
            .select({ usage: signingKeys.usage, scheme: signingKeys.scheme })
            .from(signingKeys)
            .where(and(eq(signingKeys.projectId, projectId), eq(signingKeys.state, "active"))),
        db
            .select({ enabled: storageMirrors.enabled, required: storageMirrors.required })
            .from(storageMirrors)
            .where(eq(storageMirrors.projectId, projectId)),
    ]);
    const pendingReleases = recentDrafts[0]?.total ?? 0;
    return {
        mirrors,
        activeKeys,
        pendingReleases,
        releases: [...recentDrafts, ...recentPlans]
            .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
            .slice(0, shown),
        totalReleases: statistics[0]!.total + pendingReleases,
        readyReleases: statistics[0]!.ready,
        verifiedArtifacts: statistics[0]!.verified,
        totalArtifacts: statistics[0]!.artifacts,
        failedReleases: failed[0]!.total,
        announcements: recentAnnouncements,
        totalAnnouncements: recentAnnouncements[0]?.total ?? 0,
        published: recentAnnouncements[0]?.published ?? 0,
        draftAnnouncements: recentAnnouncements[0]?.drafts ?? 0,
    };
}

export async function distributionOverview(
    userId: string,
    orgId: string,
    projectId: string,
    sparkle: boolean,
    repos: boolean,
) {
    await requireProjectRole(userId, orgId, projectId, "viewer");
    const db = getDb();
    const [publications, packages, sparkleRows] = await Promise.all([
        repos
            ? db
                  .selectDistinctOn([repoPublications.format], {
                      format: repoPublications.format,
                      state: repoPublications.state,
                      validUntil: repoPublications.validUntil,
                  })
                  .from(repoPublications)
                  .where(eq(repoPublications.projectId, projectId))
                  .orderBy(
                      repoPublications.format,
                      desc(eq(repoPublications.state, "verified")),
                      desc(repoPublications.createdAt),
                      desc(repoPublications.publicationSequence),
                  )
            : [],
        repos
            ? db
                  .select({ format: repoPackages.format, total: count() })
                  .from(repoPackages)
                  .where(
                      and(
                          eq(repoPackages.projectId, projectId),
                          eq(repoPackages.state, "verified"),
                      ),
                  )
                  .groupBy(repoPackages.format)
            : [],
        sparkle
            ? db
                  .select({
                      state: sparklePublications.state,
                      expiresAt: sparklePublications.expiresAt,
                  })
                  .from(sparklePublications)
                  .where(eq(sparklePublications.projectId, projectId))
                  .orderBy(
                      desc(eq(sparklePublications.state, "verified")),
                      desc(sparklePublications.createdAt),
                      desc(sparklePublications.publicationSequence),
                  )
                  .limit(1)
            : [],
    ]);
    return { publications, packages, latestSparklePublication: sparkleRows[0] };
}
