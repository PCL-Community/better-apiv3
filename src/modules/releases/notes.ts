import type { Database } from "@/infrastructure/db";
import { releaseNotes, releases } from "@/infrastructure/db/schema";
import { and, eq, ne, sql } from "drizzle-orm";

export async function writeReleaseNote(
    tx: Database,
    releaseId: string,
    locale: string,
    notesMarkdown: string,
    userId: string,
) {
    const [row] = await tx
        .insert(releaseNotes)
        .values({ releaseId, locale, notesMarkdown, updatedBy: userId })
        .onConflictDoUpdate({
            target: [releaseNotes.releaseId, releaseNotes.locale],
            set: { notesMarkdown, updatedBy: userId, updatedAt: new Date() },
        })
        .returning();
    if (!row) {
        throw new Error("Failed to save release note");
    }
    return row;
}

export async function preserveLegacyNotes(
    tx: Database,
    projectId: string,
    defaultLocale: string,
    releaseId?: string,
) {
    const originals = tx
        .select({
            releaseId: releases.id,
            locale: sql<string>`${defaultLocale}::text`.as("locale"),
            notesMarkdown: releases.notes,
            updatedBy: sql`null::text`.as("updated_by"),
            createdAt: releases.createdAt,
            updatedAt: releases.updatedAt,
        })
        .from(releases)
        .where(
            and(
                eq(releases.projectId, projectId),
                releaseId ? eq(releases.id, releaseId) : undefined,
                ne(releases.notes, ""),
            ),
        );
    await tx.insert(releaseNotes).select(originals).onConflictDoNothing();
}

export async function syncDefaultNotes(
    tx: Database,
    projectId: string,
    defaultLocale: string,
    releaseId?: string,
) {
    const notes = sql<string>`coalesce((
        select ${releaseNotes.notesMarkdown} from ${releaseNotes}
        where ${releaseNotes.releaseId} = ${releases.id}
          and ${releaseNotes.locale} = ${defaultLocale}
    ), '')`;
    await tx
        .update(releases)
        .set({ notes, rowVersion: sql`${releases.rowVersion} + 1` })
        .where(
            and(
                eq(releases.projectId, projectId),
                releaseId ? eq(releases.id, releaseId) : undefined,
                ne(releases.notes, notes),
            ),
        );
}
