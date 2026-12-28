import { getNamespaceVersion, getOrLoadCached } from "@/infrastructure/cache/public-cache";
import { getDb } from "@/infrastructure/db";
import { automationPlans, releaseNotes, releases } from "@/infrastructure/db/schema";
import { ApiError } from "@/infrastructure/http/errors";
import { negotiateLocale, selectTranslationLocale } from "@/infrastructure/i18n/negotiate";
import { getMetrics } from "@/infrastructure/metrics";

import { getPublicProjectBySlugs } from "@/modules/projects/queries";
import { and, eq, isNotNull } from "drizzle-orm";
import { createHash } from "node:crypto";

import { publicReleaseNotes } from "./public-notes";

export async function getPublicReleaseNotes(input: {
    org: string;
    project: string;
    releaseId: string;
    queryLocale: string | null;
    acceptLanguage: string | null;
}) {
    const [ns, projectVersion] = await Promise.all([
        getNamespaceVersion(`pub:ns:notes:${input.releaseId}`),
        getNamespaceVersion(`pub:ns:project:${input.org}:${input.project}`),
    ]);
    const localeDigest = createHash("sha256")
        .update(`${input.queryLocale ?? ""}|${input.acceptLanguage ?? ""}`)
        .digest("hex")
        .slice(0, 16);
    const cacheKey = `pub:notes:${input.releaseId}:v${ns}:p${projectVersion}:${input.org}:${input.project}:${localeDigest}`;

    const { value, stale } = await getOrLoadCached({
        kind: "release_notes",
        cacheable: ns !== null && projectVersion !== null,
        key: cacheKey,
        ttlSeconds: 60,
        loader: async () => {
            const db = getDb();
            const projectRow = await getPublicProjectBySlugs(db, input.org, input.project);
            if (!projectRow) {
                throw ApiError.notFound("PROJECT_NOT_FOUND", "项目不存在");
            }
            const [release] = await db
                .select()
                .from(releases)
                .where(
                    and(
                        eq(releases.projectId, projectRow.project.id),
                        eq(releases.id, input.releaseId),
                    ),
                )
                .limit(1);
            if (!release) {
                throw ApiError.notFound("RELEASE_NOT_FOUND", "版本不存在");
            }
            const [deployment] = await db
                .select({ id: automationPlans.id })
                .from(automationPlans)
                .where(
                    and(eq(automationPlans.id, release.id), isNotNull(automationPlans.publishedAt)),
                )
                .limit(1);
            if (!deployment) {
                throw ApiError.notFound("RELEASE_NOT_PUBLIC", "版本还没有公开部署");
            }
            const rows = await db
                .select()
                .from(releaseNotes)
                .where(eq(releaseNotes.releaseId, release.id));
            const available = publicReleaseNotes(projectRow.project, release.notes, rows);
            if (available.size === 0) {
                throw ApiError.notFound("RELEASE_NOTES_NOT_FOUND", "发布说明不存在");
            }
            const negotiation = negotiateLocale({
                query: input.queryLocale,
                acceptLanguage: input.acceptLanguage,
                supported: projectRow.project.supportedLocales,
                defaultLocale: projectRow.project.defaultLocale,
            });
            const selection = selectTranslationLocale({
                requestedLocale: negotiation.requestedLocale,
                availableLocales: Array.from(available.keys()),
                projectDefaultLocale: projectRow.project.defaultLocale,
            });
            if (!selection) {
                throw ApiError.notFound("RELEASE_NOTES_NOT_FOUND", "发布说明不存在");
            }
            return {
                releaseId: release.id,
                version: release.version,
                versionCode: release.versionCode,
                requestedLocale: negotiation.requestedLocale,
                locale: selection.locale,
                fallbackUsed: selection.fallbackUsed,
                availableLocales: Array.from(available.keys()),
                notesMarkdown: available.get(selection.locale) ?? "",
            };
        },
    });

    if (value.fallbackUsed) {
        getMetrics().i18nFallbacksTotal.inc({ resource: "release_notes" });
    }

    return {
        ...value,
        stale,
    };
}
