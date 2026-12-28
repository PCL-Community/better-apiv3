import { getDb } from "@/infrastructure/db";
import {
    artifacts,
    automationChannels,
    automationFiles,
    automationPendingObjects,
    automationPlans,
    channelRepoMemberships,
    channels,
    channelSparklePointers,
    distributionJobs,
    jobs,
    objectMirrorStates,
    projects,
    releases,
    repoPackages,
    sparklePublications,
    unsignedNightlyReceipts,
} from "@/infrastructure/db/schema";
import { getLogger } from "@/infrastructure/http/logger";
import {
    cleanupPendingObjects,
    clearIdleMirrors,
    sweepPendingObjects,
} from "@/infrastructure/storage/pending";
import { isStorageConfigured } from "@/infrastructure/storage/s3";
import { recordAudit } from "@/modules/audit/service";
import { sha256 } from "@/modules/automation/protocol";
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";

type Candidate = {
    id: string;
    channel_id: string;
    project_id: string;
    organization_id: string;
};

function eligibleNightlies(projectId?: string) {
    return sql`
        with ranked as (
            select p.id, p.channel_id, r.project_id, r.organization_id, p.state, p.published_at,
                   p.created_at, p.head, p.approval, ac.current_id,
                   coalesce((ac.settings->>'retention')::int, 30) as keep,
                   row_number() over (
                       partition by p.channel_id, (p.published_at is null)
                       order by p.published_at desc, p.created_at desc, p.id desc
                   ) as position
            from ${automationPlans} p
            join ${automationChannels} ac on ac.channel_id = p.channel_id
            join ${releases} r on r.id = p.id
            where r.version_commit is not null
              and p.approval::jsonb->>'mode' = 'scheduled'
              and p.approval::jsonb->>'publishGithub' = 'false'
              and p.github_published_at is null and p.external_id is null
              ${projectId ? sql`and r.project_id = ${projectId}` : sql``}
        )
        select n.id, n.channel_id, n.project_id, n.organization_id
        from ranked n
        where n.id is distinct from n.current_id
          and n.state in ('published', 'failed', 'cancelled')
          and (
              (n.published_at is not null and n.position > n.keep)
              or (n.published_at is null and n.state in ('failed','cancelled')
                  and (n.approval::jsonb->>'expiresAt')::timestamptz < now())
          )
          and ((n.head is null and n.published_at is null)
            or (n.head::jsonb->>'expiresAt')::timestamptz < now())
          and not exists (
              select 1 from ${repoPackages} rp
              where rp.release_id = n.id and
                ((n.published_at is not null and (rp.object_key is not null or rp.state <> 'retired'))
                or exists (
                    select 1 from ${distributionJobs} dj where (dj.plan_id <> n.id or dj.state = 'active')
                        and dj.state in ('active', 'ready', 'preparing') and dj.package_ids @> jsonb_build_array(rp.id)
                        and n.published_at is null
                ) or exists (
                    select 1 from ${channelRepoMemberships} m
                    where m.repo_package_id = rp.id and m.removed_at is null
                ))
          )
          and not exists (
              select 1 from ${sparklePublications} sp
              left join ${channelSparklePointers} ptr on ptr.publication_id = sp.id
              where sp.release_id = n.id and (sp.expires_at >= now() or ptr.publication_id is not null)
          )
          and not exists (
              select 1 from ${automationFiles} f
              where f.plan_id = n.id and (
                  exists (select 1 from ${objectMirrorStates} ms where ms.object_key = f.object_key
                          and ms.state in ('pending', 'syncing'))
                  or exists (select 1 from ${jobs} j where j.project_id = n.project_id
                      and j.state in ('queued','running') and j.payload->>'objectKey' = f.object_key)
              )
          )
    `;
}

async function prune(candidate: Candidate) {
    const { id, project_id: projectId } = candidate;
    return getDb().transaction(async (tx) => {
        const [locked] = await tx
            .select({ id: projects.id })
            .from(projects)
            .where(eq(projects.id, projectId))
            .for("update", { skipLocked: true });
        if (!locked) {
            return null;
        }
        await tx
            .select({ id: automationChannels.channelId })
            .from(automationChannels)
            .innerJoin(channels, eq(channels.id, automationChannels.channelId))
            .where(eq(channels.projectId, projectId))
            .orderBy(automationChannels.channelId)
            .for("update", { of: automationChannels });
        const busy = await tx
            .select({ id: automationPlans.id })
            .from(automationPlans)
            .innerJoin(releases, eq(releases.id, automationPlans.id))
            .where(
                and(
                    eq(releases.projectId, projectId),
                    inArray(automationPlans.state, ["queued", "dispatching", "building"]),
                ),
            )
            .limit(1);
        if (busy.length) {
            return null;
        }
        const check = await tx.execute(sql`${eligibleNightlies(projectId)} and n.id = ${id}`);
        if (!check.rows.length) {
            return null;
        }
        const files = await tx.execute<{ object_key: string; size: string }>(sql`
            with owned as (
                select object_key, size from ${automationFiles} where plan_id = ${id}
                union all
                select object_key, size from ${artifacts} where release_id = ${id} and object_key is not null
                union all
                select object_key, declared_size from ${repoPackages} where release_id = ${id} and object_key is not null
            )
            select o.object_key, max(o.size) as size from owned o
            where not exists (select 1 from ${automationFiles} f
                              where f.object_key = o.object_key and f.plan_id <> ${id})
              and not exists (select 1 from ${artifacts} a
                              where a.object_key = o.object_key and a.release_id <> ${id})
              and not exists (select 1 from ${repoPackages} rp where rp.object_key = o.object_key and rp.release_id <> ${id})
              and not exists (select 1 from ${automationPendingObjects} p
                              where p.project_id = ${projectId} and p.object_key = o.object_key)
            group by o.object_key
        `);
        const keys = files.rows.map((file) => file.object_key);
        if (!(await clearIdleMirrors(tx, projectId, keys))) {
            return null;
        }
        const retired = await tx
            .select({ id: repoPackages.id })
            .from(repoPackages)
            .where(and(eq(repoPackages.releaseId, id)));
        if (retired.length) {
            const ids = retired.map((pkg) => pkg.id);
            await tx
                .delete(channelRepoMemberships)
                .where(
                    and(
                        inArray(channelRepoMemberships.repoPackageId, ids),
                        isNotNull(channelRepoMemberships.removedAt),
                    ),
                );
            await tx.delete(repoPackages).where(inArray(repoPackages.id, ids));
        }
        const [attempt] = await tx
            .select({
                head: automationPlans.head,
                commit: releases.versionCommit,
            })
            .from(automationPlans)
            .innerJoin(releases, eq(releases.id, automationPlans.id))
            .where(
                and(
                    eq(automationPlans.id, id),
                    inArray(automationPlans.state, ["failed", "cancelled"]),
                    sql`${automationPlans.scheduledCommit} is null and ${automationPlans.preparation} is null
                    and ${automationPlans.publishedAt} is null and jsonb_array_length(${automationPlans.signatures}) = 0`,
                ),
            )
            .for("update");
        if (attempt?.head && attempt.commit) {
            await tx.insert(unsignedNightlyReceipts).values({
                id,
                channelId: candidate.channel_id,
                commit: attempt.commit,
                digest: sha256(attempt.head),
            });
        }
        await tx
            .delete(releases)
            .where(and(eq(releases.id, id), isNotNull(releases.versionCommit)));
        await recordAudit(tx, {
            action: "automation.nightly_pruned",
            targetType: "release",
            targetId: id,
            organizationId: candidate.organization_id,
            metadata: { projectId, channelId: candidate.channel_id, objects: keys.length },
        });
        if (!keys.length) {
            return [];
        }
        return tx
            .insert(automationPendingObjects)
            .values(
                files.rows.map((file) => ({
                    projectId,
                    objectKey: file.object_key,
                    size: Number(file.size),
                })),
            )
            .returning({ id: automationPendingObjects.id });
    });
}

export async function cleanupNightlies(limit = 50) {
    const cleaned = { releases: 0, objects: 0 };
    if (!isStorageConfigured()) {
        return cleaned;
    }
    await sweepPendingObjects(limit);
    const candidates = await getDb().execute<Candidate>(sql`
        ${eligibleNightlies()}
        order by n.created_at, n.id limit ${limit}
    `);
    for (const candidate of candidates.rows) {
        try {
            const pending = await prune(candidate);
            if (pending !== null) {
                cleaned.releases++;
                cleaned.objects += await cleanupPendingObjects(pending);
            }
        } catch (error) {
            getLogger().warn({ err: error, releaseId: candidate.id }, "will retry Nightly cleanup");
        }
    }
    return cleaned;
}
