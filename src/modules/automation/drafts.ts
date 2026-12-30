import { requireLockedProjectRole } from "@/modules/access/service";
import { getDb } from "@/infrastructure/db";
import { channels, projects, releaseDrafts } from "@/infrastructure/db/schema";
import { ApiError } from "@/infrastructure/http/errors";
import { and, desc, eq, getTableColumns, sql } from "drizzle-orm";
import { z } from "zod";
import { translations } from "./protocol";

export const draftInput = z
    .strictObject({
        id: z.uuid().optional(),
        revision: z.int().positive().optional(),
        channelId: z.uuid(),
        locales: z.array(z.string()).optional(),
        version: z.string().trim().max(64),
        translations,
    })
    .refine((v) => !!v.id === !!v.revision);

export function draftsFor(projectId: string, id?: string) {
    return getDb()
        .select({ ...getTableColumns(releaseDrafts), channelName: channels.name })
        .from(releaseDrafts)
        .innerJoin(channels, eq(releaseDrafts.channelId, channels.id))
        .where(
            and(eq(releaseDrafts.projectId, projectId), id ? eq(releaseDrafts.id, id) : undefined),
        )
        .orderBy(desc(releaseDrafts.updatedAt));
}

export function draftMatch(projectId: string, id: string, revision: number) {
    return and(
        eq(releaseDrafts.id, id),
        eq(releaseDrafts.projectId, projectId),
        eq(releaseDrafts.revision, revision),
    );
}

export const staleDraft = () => ApiError.conflict("DRAFT_STALE", "草稿已变更或已发布，请刷新页面");

export async function saveDraft(
    userId: string,
    projectId: string,
    input: z.infer<typeof draftInput>,
) {
    return getDb().transaction(async (tx) => {
        await requireLockedProjectRole(tx, userId, projectId, "maintainer");
        const [project] = await tx
            .select({ locales: projects.supportedLocales })
            .from(projects)
            .innerJoin(channels, eq(channels.projectId, projects.id))
            .where(and(eq(projects.id, projectId), eq(channels.id, input.channelId)))
            .for("share", { of: projects });
        const { id, revision, locales, ...data } = input;
        if (
            !project
            || Object.keys(input.translations).some((l) => !project.locales.includes(l))
            || (locales
                && (locales.length !== project.locales.length
                    || project.locales.some((l) => !locales.includes(l))))
        ) {
            throw ApiError.badRequest("DRAFT_INVALID", "请检查频道及更新日志语言");
        }
        if (id && revision) {
            const [draft] = await tx
                .select()
                .from(releaseDrafts)
                .where(draftMatch(projectId, id, revision))
                .for("update");
            if (!draft) {
                throw staleDraft();
            }
            const hidden = Object.fromEntries(
                Object.entries(draft.translations).filter(
                    ([locale]) => !project.locales.includes(locale),
                ),
            );
            const [updated] = await tx
                .update(releaseDrafts)
                .set({
                    ...data,
                    translations: translations.parse({ ...hidden, ...data.translations }),
                    updatedAt: new Date(),
                    revision: sql`${releaseDrafts.revision}+1`,
                })
                .where(draftMatch(projectId, id, revision))
                .returning();
            if (!updated) {
                throw staleDraft();
            }
            return updated;
        }
        const [result] = await tx
            .insert(releaseDrafts)
            .values({ ...data, projectId })
            .returning();
        return result;
    });
}
