import { z } from "@hono/zod-openapi";

export const ReleaseNoteSchema = z
    .object({
        releaseId: z.uuid(),
        locale: z.string(),
        notesMarkdown: z.string(),
        updatedAt: z.iso.datetime(),
    })
    .openapi("ReleaseNote");

export const ReleaseNoteListSchema = z
    .object({ items: z.array(ReleaseNoteSchema) })
    .openapi("ReleaseNoteList");

export type ReleaseNoteDto = z.infer<typeof ReleaseNoteSchema>;
