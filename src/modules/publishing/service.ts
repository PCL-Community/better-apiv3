import { type Database, getDb } from "@/infrastructure/db";
import { releaseNotes, releases } from "@/infrastructure/db/schema";
import { ApiError } from "@/infrastructure/http/errors";
import { requireProjectRole } from "@/modules/projects/service";
import { and, eq } from "drizzle-orm";
import type { ReleaseNoteDto } from "./schemas";

async function loadRelease(
    projectId: string,
    releaseId: string,
    db: Database = getDb(),
    lock?: "update",
): Promise<typeof releases.$inferSelect> {
    const query = db
        .select()
        .from(releases)
        .where(and(eq(releases.projectId, projectId), eq(releases.id, releaseId)))
        .limit(1);
    const [release] = await (
        lock
            ? query.for(lock)
            : query
    );
    if (!release) {
        throw ApiError.notFound("RELEASE_NOT_FOUND", "版本不存在");
    }
    return release;
}

export async function listReleaseNotes(
    userId: string,
    organizationId: string,
    projectId: string,
    releaseId: string,
): Promise<ReleaseNoteDto[]> {
    return getDb().transaction(
        async (tx) => {
            const { project } = await requireProjectRole(
                userId,
                organizationId,
                projectId,
                "viewer",
                tx,
            );
            const release = await loadRelease(projectId, releaseId, tx);
            const rows = await tx.select()
                .from(releaseNotes)
                .where(eq(releaseNotes.releaseId, releaseId));
            const items = rows.map((row) => (
                {
                    releaseId,
                    locale: row.locale,
                    notesMarkdown: row.notesMarkdown,
                    updatedAt: row.updatedAt.toISOString(),
                }
            ));
            if (release.notes && !items.some((item) => item.locale === project.defaultLocale)) {
                items.push({
                    releaseId,
                    locale: project.defaultLocale,
                    notesMarkdown: release.notes,
                    updatedAt: release.updatedAt.toISOString(),
                });
            }
            return items;
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
    );
}
