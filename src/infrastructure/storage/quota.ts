import type { Database } from "@/infrastructure/db";
import {
    artifacts,
    automationFiles,
    automationPendingObjects,
    releases,
    repoPackages,
} from "@/infrastructure/db/schema";
import { getConfig } from "@/infrastructure/config";
import { ApiError } from "@/infrastructure/http/errors";
import { sql } from "drizzle-orm";

export async function checkStorageQuota(
    db: Pick<Database, "execute">,
    projectId: string,
    size: number,
    objectKey?: string,
) {
    const { rows } = await db.execute<{ total: string }>(sql`
        with owned as (
            select object_key, size from ${artifacts} where project_id = ${projectId}
            union all
            select f.object_key, f.size from ${automationFiles} f
            join ${releases} r on r.id = f.plan_id
            where r.project_id = ${projectId} and f.target_id is null
            union all
            select object_key, verified_size from ${repoPackages}
            where project_id = ${projectId} and object_key not like 'automation/%'
              and state in ('verified', 'retired')
        ), pending as (
            select p.object_key, max(p.size) as size from ${automationPendingObjects} p
            where p.project_id = ${projectId}
              and p.object_key is distinct from ${objectKey ?? null}
              and not exists (select 1 from owned where owned.object_key = p.object_key)
            group by p.object_key
        )
        select coalesce((select sum(size) from owned), 0) +
               coalesce((select sum(size) from pending), 0) as total
    `);
    if (Number(rows[0]?.total ?? 0) + size > getConfig().project.maxStorage) {
        throw new ApiError(413, "PROJECT_STORAGE_QUOTA_EXCEEDED", "项目存储配额已满");
    }
}
