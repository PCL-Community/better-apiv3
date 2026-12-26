import { getNamespaceVersion, getOrLoadCached } from "@/infrastructure/cache/public-cache";
import { getDb } from "@/infrastructure/db";
import {
    channelManifestPointers,
    channels,
    deployments,
    manifestPublications,
    objectSignatures,
    projectTargets,
    releaseNotes,
    releases,
} from "@/infrastructure/db/schema";
import { ApiError } from "@/infrastructure/http/errors";
import { negotiateLocale, selectTranslationLocale } from "@/infrastructure/i18n/negotiate";
import { getMetrics } from "@/infrastructure/metrics";
import { readObjectBytes } from "@/infrastructure/storage/s3";
import { getPublicProjectBySlugs } from "@/modules/projects/queries";
import { and, desc, eq, isNotNull } from "drizzle-orm";
import { createHash } from "node:crypto";

export async function getPublicManifest(input: {
    org: string;
    project: string;
    channel: string;
    platform: string;
    arch: string;
    packageFormat: string;
    delivery?: string | null;
}) {
    if (input.delivery === "package_repo") {
        throw ApiError.notFound("TARGET_NOT_DIRECT", "包仓库目标不提供自更新清单");
    }

    const ns = await getNamespaceVersion(`pub:ns:manifest:${input.org}:${input.project}`);
    const cacheKey = [
        `pub:manifest:ptr:${input.org}:${input.project}:${input.channel}`,
        `v${ns}`,
        input.platform,
        input.arch,
        input.packageFormat,
    ].join(":");

    const { value, stale } = await getOrLoadCached({
        kind: "manifest_pointer",
        cacheable: ns !== null,
        key: cacheKey,
        ttlSeconds: 60,
        isUsable: (entry) => entry.expiresAt > Date.now(),
        loader: async () => {
            const db = getDb();
            const projectRow = await getPublicProjectBySlugs(db, input.org, input.project);
            if (!projectRow) {
                throw ApiError.notFound("PROJECT_NOT_FOUND", "项目不存在");
            }
            const [channel] = await db
                .select()
                .from(channels)
                .where(and(
                    eq(channels.projectId, projectRow.project.id),
                    eq(channels.slug, input.channel),
                ))
                .limit(1);
            if (!channel) {
                throw ApiError.notFound("CHANNEL_NOT_FOUND", "频道不存在");
            }
            const [target] = await db
                .select()
                .from(projectTargets)
                .where(and(
                    eq(projectTargets.projectId, projectRow.project.id),
                    eq(projectTargets.platform, input.platform as "windows" | "linux" | "macos"),
                    eq(projectTargets.arch, input.arch as "x64" | "arm64" | "universal"),
                    eq(projectTargets.packageFormat, input.packageFormat),
                    eq(projectTargets.delivery, "direct"),
                ))
                .limit(1);
            if (!target || target.delivery !== "direct") {
                throw ApiError.notFound("TARGET_NOT_DIRECT", "目标不是 direct 自更新目标");
            }
            const [pointer] = await db
                .select({ pointer: channelManifestPointers, publication: manifestPublications })
                .from(channelManifestPointers)
                .innerJoin(
                    manifestPublications,
                    eq(channelManifestPointers.publicationId, manifestPublications.id),
                )
                .where(and(
                    eq(channelManifestPointers.channelId, channel.id),
                    eq(channelManifestPointers.targetId, target.id),
                ))
                .limit(1);
            if (!pointer || pointer.publication.state !== "verified") {
                throw ApiError.notFound("NO_DEPLOYMENT", "当前频道没有可用部署");
            }
            const expiresAt = pointer.publication.expiresAt.getTime();
            if (expiresAt <= Date.now()) {
                throw ApiError.unavailable("MANIFEST_EXPIRED", "更新清单已过期，请稍后重试");
            }
            let bytes: Uint8Array;
            try {
                bytes = await readObjectBytes({
                    key: pointer.publication.objectKey,
                    abortSignal: AbortSignal.timeout(5_000),
                });
            } catch {
                throw ApiError.unavailable("MANIFEST_UNAVAILABLE", "清单对象暂时不可用");
            }
            return {
                expiresAt,
                id: pointer.publication.id,
                sha256: pointer.publication.sha256,
                objectKey: pointer.publication.objectKey,
                bytesBase64: Buffer.from(bytes).toString("base64"),
            };
        },
    });

    return {
        expiresAt: value.expiresAt,
        id: value.id,
        sha256: value.sha256,
        objectKey: value.objectKey,
        get bytes() {
            const bytes = Buffer.from(value.bytesBase64, "base64");
            return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        },
        stale,
    };
}

export async function getPublicManifestObject(input: {
    org: string;
    project: string;
    sha256: string;
    suffix: string | null;
}) {
    const cacheKey = `pub:manifest:obj:${input.org}:${input.project}:${input.sha256}:${input.suffix
                                                                                       ?? "json"}`;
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
                .from(manifestPublications)
                .where(and(
                    eq(manifestPublications.projectId, projectRow.project.id),
                    eq(manifestPublications.sha256, input.sha256),
                    eq(manifestPublications.state, "verified"),
                    isNotNull(manifestPublications.deploymentId),
                ))
                .limit(1);
            if (!publication) {
                throw ApiError.notFound("MANIFEST_NOT_FOUND", "清单不存在");
            }
            if (input.suffix) {
                const scheme = input.suffix === "mldsa"
                    ? "ml-dsa-87"
                    : "rsa-4096";
                const [signature] = await db
                    .select()
                    .from(objectSignatures)
                    .where(and(
                        eq(objectSignatures.publicationId, publication.id),
                        eq(objectSignatures.scheme, scheme),
                    ))
                    .limit(1);
                if (!signature) {
                    throw ApiError.unavailable("SIGNATURE_UNAVAILABLE", "清单签名暂不可用");
                }
                return {
                    bytesBase64: signature.signatureBase64,
                    contentType: "application/octet-stream",
                };
            }
            try {
                const bytes = await readObjectBytes({
                    key: publication.objectKey,
                    abortSignal: AbortSignal.timeout(5_000),
                });
                return {
                    bytesBase64: Buffer.from(bytes).toString("base64"),
                    contentType: "application/json",
                };
            } catch {
                throw ApiError.unavailable("MANIFEST_UNAVAILABLE", "清单对象暂时不可用");
            }
        },
    });

    return {
        bytes: Buffer.from(value.bytesBase64, "base64"),
        contentType: value.contentType,
        stale,
    };
}

export async function getPublicReleaseNotes(input: {
    org: string;
    project: string;
    releaseId: string;
    queryLocale: string | null;
    acceptLanguage: string | null;
}) {
    const ns = await getNamespaceVersion(`pub:ns:notes:${input.releaseId}`);
    const localeDigest = createHash("sha256")
        .update(`${input.queryLocale ?? ""}|${input.acceptLanguage ?? ""}`)
        .digest("hex")
        .slice(0, 16);
    const cacheKey = `pub:notes:${input.releaseId}:v${ns}:${input.org}:${input.project}:${localeDigest}`;

    const { value, stale } = await getOrLoadCached({
        kind: "release_notes",
        cacheable: ns !== null,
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
                .where(and(
                    eq(releases.projectId, projectRow.project.id),
                    eq(releases.id, input.releaseId),
                ))
                .limit(1);
            if (!release) {
                throw ApiError.notFound("RELEASE_NOT_FOUND", "版本不存在");
            }
            const [deployment] = await db
                .select({ id: deployments.id })
                .from(deployments)
                .where(and(
                    eq(deployments.projectId, projectRow.project.id),
                    eq(deployments.releaseId, release.id),
                ))
                .orderBy(desc(deployments.sequence))
                .limit(1);
            if (!deployment) {
                throw ApiError.notFound("RELEASE_NOT_PUBLIC", "版本还没有公开部署");
            }
            const rows = await db
                .select()
                .from(releaseNotes)
                .where(eq(releaseNotes.releaseId, release.id));
            const available = new Map(rows.map((row) => [row.locale, row.notesMarkdown]));
            if (release.notes && !available.has(projectRow.project.defaultLocale)) {
                available.set(projectRow.project.defaultLocale, release.notes);
            }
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
                requestedLocale: negotiation.locale,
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
