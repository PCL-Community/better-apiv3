import { type Database, getDb } from "@/infrastructure/db";
import {
    artifacts,
    automationFiles,
    automationPendingObjects as pending,
    automationPlans,
    channelRepoMemberships,
    distributionJobs,
    jobs,
    objectMirrorStates,
    projects,
    repoPackages,
} from "@/infrastructure/db/schema";
import { getLogger } from "@/infrastructure/http/logger";
import { and, eq, inArray, sql } from "drizzle-orm";
import { deleteObject, getStorageBucket } from "./s3";

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

export async function releaseBuildFiles(tx: Tx, projectId: string, planId: string) {
    const packages = await tx
        .delete(repoPackages)
        .where(
            and(
                eq(repoPackages.projectId, projectId),
                eq(repoPackages.releaseId, planId),
                sql`exists (select 1 from ${automationPlans} p where p.id = ${planId}
            and p.published_at is null and p.preparation is null
            and jsonb_array_length(p.signatures) = 0)`,
                sql`not exists (select 1 from ${channelRepoMemberships} m
            where m.repo_package_id = ${repoPackages.id})`,
                sql`not exists (select 1 from ${distributionJobs} d
            where (d.plan_id <> ${planId} or d.state = 'active')
            and d.package_ids @> jsonb_build_array(${repoPackages.id}))`,
            ),
        )
        .returning({ objectKey: repoPackages.objectKey, size: repoPackages.declaredSize });
    const files = await tx
        .delete(automationFiles)
        .where(eq(automationFiles.planId, planId))
        .returning({ objectKey: automationFiles.objectKey, size: automationFiles.size });
    const targets = await tx
        .delete(artifacts)
        .where(eq(artifacts.releaseId, planId))
        .returning({ objectKey: artifacts.objectKey, size: artifacts.size });
    const objects = new Map<string, number>();
    for (const { objectKey, size } of [...files, ...targets, ...packages]) {
        if (objectKey) {
            objects.set(objectKey, size);
        }
    }
    if (!objects.size) {
        return [];
    }
    return tx
        .insert(pending)
        .values(Array.from(objects, ([objectKey, size]) => ({ projectId, objectKey, size })))
        .returning({ id: pending.id });
}

export async function clearIdleMirrors(tx: Tx, projectId: string, keys: string[]) {
    if (!keys.length) {
        return true;
    }
    if (keys.some((key) => !key.startsWith(`automation/${projectId}/`))) {
        return false;
    }
    const localMirrors = and(
        eq(objectMirrorStates.projectId, projectId),
        inArray(objectMirrorStates.objectKey, keys),
    );
    const mirrors = await tx
        .select({ state: objectMirrorStates.state })
        .from(objectMirrorStates)
        .where(localMirrors)
        .for("update");
    if (mirrors.some((m) => m.state === "pending" || m.state === "syncing")) {
        return false;
    }
    const [sync] = await tx
        .select({ id: jobs.id })
        .from(jobs)
        .where(
            and(
                eq(jobs.projectId, projectId),
                inArray(jobs.state, ["queued", "running"]),
                inArray(sql<string>`${jobs.payload}->>'objectKey'`, keys),
            ),
        )
        .limit(1);
    if (sync) {
        return false;
    }
    await tx.delete(objectMirrorStates).where(localMirrors);
    return true;
}

async function removePending(tx: Tx, id: string) {
    const [row] = await tx
        .select()
        .from(pending)
        .where(eq(pending.id, id))
        .for("update", { skipLocked: true });
    if (!row) {
        return;
    }
    const { projectId, objectKey: key } = row;
    await tx
        .select({ id: projects.id })
        .from(projects)
        .where(eq(projects.id, projectId))
        .for("update");
    const { rows } = await tx.execute<{ owned: boolean; packaged: boolean }>(sql`
        select exists(select 1 from ${automationFiles} where object_key = ${key})
            or exists(select 1 from ${artifacts} where object_key = ${key})
            or exists(select 1 from ${pending}
                      where project_id = ${projectId} and object_key = ${key} and id <> ${id}) as owned,
            exists(select 1 from ${repoPackages} where object_key = ${key}) as packaged
    `);
    if (!rows[0]!.owned) {
        if (rows[0]!.packaged || !(await clearIdleMirrors(tx, projectId, [key]))) {
            return;
        }
        await deleteObject({ bucket: getStorageBucket(), key });
    }
    await tx.delete(pending).where(eq(pending.id, id));
    return !rows[0]!.owned;
}

export async function cleanupPendingObjects(objects: { id: string }[]) {
    let deleted = 0;
    for (const { id } of objects) {
        try {
            if (await getDb().transaction((tx) => removePending(tx, id))) {
                deleted++;
            }
        } catch (error) {
            getLogger().warn({ err: error, id }, "will retry automation object cleanup");
        }
    }
    return deleted;
}

export async function sweepPendingObjects(limit: number) {
    const { rows } = await getDb().execute<{ id: string }>(sql`
        update ${pending} set check_at = now() + interval '15 minutes'
        where id in (
            select id from ${pending} where check_at <= now()
            order by check_at, id limit ${limit} for update skip locked
        ) returning id
    `);
    await cleanupPendingObjects(rows);
}
