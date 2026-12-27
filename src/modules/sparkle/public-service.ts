import { getNamespaceVersion, getOrLoadCached } from "@/infrastructure/cache/public-cache";
import { getDb } from "@/infrastructure/db";
import {
    automationPlans,
    channels,
    channelSparklePointers,
    projectSparkleConfigs,
    projectTargets,
    releaseNotes,
    releases,
    sparklePublications,
    sparkleSignatures,
} from "@/infrastructure/db/schema";
import { ApiError } from "@/infrastructure/http/errors";
import { normalizeProjectLocale } from "@/infrastructure/i18n/locales";
import { readObjectBytes } from "@/infrastructure/storage/s3";
import { getPublicProjectBySlugs } from "@/modules/projects/queries";
import { publicReleaseNotes } from "@/modules/publishing/public-notes";
import { and, eq, gt, isNotNull } from "drizzle-orm";

import { renderSafeSparkleReleaseNotesHtml } from "./xml";

export async function getPublicSparkleAppcast(input: {
    org: string;
    project: string;
    channel: string;
    arch?: string | null;
    packageFormat?: string | null;
}) {
    const ns = await getNamespaceVersion(`pub:ns:sparkle:${input.org}:${input.project}`);
    const cacheKey = [
        `pub:sparkle:ptr:${input.org}:${input.project}:${input.channel}`,
        `v${ns}`,
        input.arch ?? "auto",
        input.packageFormat ?? "auto",
    ].join(":");

    const { value, stale } = await getOrLoadCached({
        kind: "manifest_pointer",
        cacheable: ns !== null,
        key: cacheKey,
        ttlSeconds: 60,
        loader: async () => {
            const db = getDb();
            const projectRow = await getPublicProjectBySlugs(db, input.org, input.project);
            if (!projectRow) {
                throw ApiError.notFound("PROJECT_NOT_FOUND", "项目不存在");
            }
            const [config] = await db
                .select()
                .from(projectSparkleConfigs)
                .where(eq(projectSparkleConfigs.projectId, projectRow.project.id))
                .limit(1);
            if (!config || !config.enabled) {
                throw ApiError.notFound("SPARKLE_NOT_ENABLED", "该项目未启用 Sparkle Appcast");
            }
            const [channel] = await db
                .select()
                .from(channels)
                .where(
                    and(
                        eq(channels.projectId, projectRow.project.id),
                        eq(channels.slug, input.channel),
                    ),
                )
                .limit(1);
            if (!channel) {
                throw ApiError.notFound("CHANNEL_NOT_FOUND", "频道不存在");
            }
            const pointers = await db
                .select({
                    pointer: channelSparklePointers,
                    publication: sparklePublications,
                    target: projectTargets,
                })
                .from(channelSparklePointers)
                .innerJoin(
                    sparklePublications,
                    eq(channelSparklePointers.publicationId, sparklePublications.id),
                )
                .innerJoin(projectTargets, eq(channelSparklePointers.targetId, projectTargets.id))
                .where(
                    and(
                        eq(channelSparklePointers.channelId, channel.id),
                        eq(sparklePublications.state, "verified"),
                        gt(sparklePublications.expiresAt, new Date()),
                        isNotNull(sparklePublications.publishedAt),
                        eq(projectTargets.platform, "macos"),
                        eq(projectTargets.delivery, "direct"),
                        ...(
                            input.arch
                                ? [
                                    eq(
                                        projectTargets.arch,
                                        input.arch as "x64" | "arm64" | "universal",
                                    ),
                                ]
                                : []
                        ),
                        ...(
                            input.packageFormat
                                ? [eq(projectTargets.packageFormat, input.packageFormat)]
                                : []
                        ),
                    ),
                );
            if (pointers.length === 0) {
                throw ApiError.notFound("NO_DEPLOYMENT", "当前频道没有可用的 Sparkle Appcast");
            }
            let selected = pointers[0]!;
            if (pointers.length > 1) {
                const universal = pointers.find((item) => item.target.arch === "universal");
                if (universal) {
                    selected = universal;
                } else {
                    throw ApiError.badRequest(
                        "VALIDATION_ERROR",
                        "存在多个 macOS 架构目标，请指定 arch 或 package_format 查询参数",
                    );
                }
            }
            let bytes: Uint8Array;
            try {
                bytes = await readObjectBytes({ key: selected.publication.objectKey });
            } catch {
                throw ApiError.unavailable("MANIFEST_UNAVAILABLE", "Sparkle Appcast 暂时不可用");
            }
            return {
                expiresAt: selected.publication.expiresAt.getTime(),
                id: selected.publication.id,
                sha256: selected.publication.sha256,
                bytesBase64: Buffer.from(bytes).toString("base64"),
            };
        },
    });

    const remaining = value.expiresAt - Date.now();
    if (!(
        remaining > 0
    )) {
        throw ApiError.notFound("NO_DEPLOYMENT", "当前频道没有可用的 Sparkle Appcast");
    }
    return {
        maxAge: Math.min(60, Math.floor(remaining / 1000)),
        id: value.id,
        sha256: value.sha256,
        bytes: new Uint8Array(Buffer.from(value.bytesBase64, "base64")),
        stale,
    };
}

export async function getPublicSparkleObject(input: {
    org: string;
    project: string;
    sha256: string;
    suffix: "mldsa" | "rsa" | null;
}) {
    const cacheKey = `pub:sparkle:obj:${input.org}:${input.project}:${input.sha256}:${input.suffix
                                                                                      ?? "xml"}`;
    const { value, stale } = await getOrLoadCached({
        kind: "manifest_object",
        key: cacheKey,
        ttlSeconds: 3600,
        staleGraceSeconds: 86_400,
        loader: async () => {
            const db = getDb();
            const projectRow = await getPublicProjectBySlugs(db, input.org, input.project);
            if (!projectRow) {
                throw ApiError.notFound("PROJECT_NOT_FOUND", "项目不存在");
            }
            const [publication] = await db
                .select()
                .from(sparklePublications)
                .where(
                    and(
                        eq(sparklePublications.projectId, projectRow.project.id),
                        eq(sparklePublications.sha256, input.sha256),
                        eq(sparklePublications.state, "verified"),
                        isNotNull(sparklePublications.publishedAt),
                    ),
                )
                .limit(1);
            if (!publication) {
                throw ApiError.notFound("MANIFEST_NOT_FOUND", "Sparkle Appcast 不存在");
            }
            if (input.suffix) {
                const scheme = input.suffix === "mldsa"
                    ? "ml-dsa-87"
                    : "rsa-4096";
                const [sig] = await db
                    .select()
                    .from(sparkleSignatures)
                    .where(
                        and(
                            eq(sparkleSignatures.publicationId, publication.id),
                            eq(sparkleSignatures.scheme, scheme),
                        ),
                    )
                    .limit(1);
                if (!sig) {
                    throw ApiError.unavailable("SIGNATURE_UNAVAILABLE", "Sparkle 签名暂不可用");
                }
                return {
                    bytesBase64: sig.signatureBase64,
                    contentType: "application/octet-stream",
                };
            }
            try {
                const bytes = await readObjectBytes({ key: publication.objectKey });
                return {
                    bytesBase64: Buffer.from(bytes).toString("base64"),
                    contentType: "application/xml; charset=utf-8",
                };
            } catch {
                throw ApiError.unavailable("MANIFEST_UNAVAILABLE", "Sparkle Appcast 暂时不可用");
            }
        },
    });

    return {
        bytes: new Uint8Array(Buffer.from(value.bytesBase64, "base64")),
        contentType: value.contentType,
        stale,
    };
}

export async function getPublicSparkleNotesHtml(input: {
    org: string;
    project: string;
    releaseId: string;
    locale: string;
}) {
    const normalized = normalizeProjectLocale(input.locale);
    if (!normalized) {
        throw ApiError.notFound("RELEASE_NOTES_NOT_FOUND", "发布说明语言不合法");
    }
    const [ns, projectVersion] = await Promise.all([
        getNamespaceVersion(`pub:ns:notes:${input.releaseId}`),
        getNamespaceVersion(`pub:ns:project:${input.org}:${input.project}`),
    ]);
    const cacheKey = `pub:sparkle:notes:${input.releaseId}:v${ns}:p${projectVersion}:${input.org}:${input.project}:${normalized}`;

    const { value, stale } = await getOrLoadCached({
        kind: "release_notes",
        cacheable: ns !== null && projectVersion !== null,
        key: cacheKey,
        ttlSeconds: 300,
        loader: async () => {
            const db = getDb();
            const projectRow = await getPublicProjectBySlugs(db, input.org, input.project);
            if (!projectRow) {
                throw ApiError.notFound("PROJECT_NOT_FOUND", "项目不存在");
            }
            const [config] = await db
                .select()
                .from(projectSparkleConfigs)
                .where(eq(projectSparkleConfigs.projectId, projectRow.project.id))
                .limit(1);
            if (!config || !config.enabled) {
                throw ApiError.notFound("SPARKLE_NOT_ENABLED", "项目未启用 Sparkle");
            }
            const [release] = await db
                .select({
                    id: releases.id,
                    version: releases.version,
                    notes: releases.notes,
                    publishedAt: automationPlans.publishedAt,
                })
                .from(releases)
                .innerJoin(automationPlans, eq(automationPlans.id, releases.id))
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
            if (!release.publishedAt) {
                const [publicSparkle] = await db
                    .select({ id: sparklePublications.id })
                    .from(sparklePublications)
                    .where(
                        and(
                            eq(sparklePublications.projectId, projectRow.project.id),
                            eq(sparklePublications.releaseId, release.id),
                            eq(sparklePublications.state, "verified"),
                            isNotNull(sparklePublications.publishedAt),
                        ),
                    )
                    .limit(1);
                if (!publicSparkle) {
                    throw ApiError.notFound("RELEASE_NOT_PUBLIC", "版本尚未发布");
                }
            }

            if (!projectRow.project.supportedLocales.includes(normalized)) {
                throw ApiError.notFound(
                    "RELEASE_NOTES_NOT_FOUND",
                    "发布说明语言不在项目支持范围内",
                );
            }
            const [noteRow] = await db
                .select()
                .from(releaseNotes)
                .where(
                    and(
                        eq(releaseNotes.releaseId, release.id),
                        eq(releaseNotes.locale, normalized),
                    ),
                )
                .limit(1);
            const markdown = publicReleaseNotes(
                projectRow.project,
                release.notes,
                noteRow
                    ? [noteRow]
                    : [],
            )
                .get(normalized);
            if (!markdown) {
                throw ApiError.notFound("RELEASE_NOTES_NOT_FOUND", "该语言的发布说明不存在");
            }

            const html = renderSafeSparkleReleaseNotesHtml({
                title: config.feedTitle,
                version: release.version,
                notesMarkdown: markdown,
                locale: normalized,
            });
            return { html, locale: normalized };
        },
    });

    return {
        html: value.html,
        locale: value.locale,
        stale,
    };
}
