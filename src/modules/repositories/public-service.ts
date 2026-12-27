import { getNamespaceVersion, getOrLoadCached } from "@/infrastructure/cache/public-cache";
import { getDb } from "@/infrastructure/db";
import {
    channelRepoPointers,
    channels,
    organizations,
    projectRepoConfigs,
    projects,
    repoPackages,
    repoPublicationFiles,
    repoPublications,
    signingKeys,
} from "@/infrastructure/db/schema";
import type { RepoFormat, SigningKeyUsage } from "@/infrastructure/db/schema/enums";
import { ApiError } from "@/infrastructure/http/errors";
import {
    buildOpenPgpKeyringArmor,
    buildOpenPgpKeyringBinary,
} from "@/infrastructure/signing/openpgp";
import { publicObjectUrl } from "@/infrastructure/storage/keys";
import { getStorageBucket, readObjectBytes } from "@/infrastructure/storage/s3";
import { and, desc, eq, inArray, sql } from "drizzle-orm";

import { aptPoolPrefix } from "./apt";

type CachedRepoPointerMeta = {
    projectId: string;
    channelId: string;
    publicationId: string;
    validUntilIso: string | null;
    aptComponent: string;
};

type CachedRepoFileMeta = {
    objectKey: string;
    sha256: string;
    size: number;
    contentType: string;
    isImmutable: boolean;
    validUntilIso: string | null;
};

async function loadPublicRepoProject(
    orgSlug: string,
    projectSlug: string,
    format: RepoFormat,
) {
    const db = getDb();
    const [row] = await db
        .select({
            projectId: projects.id,
            enabled: projectRepoConfigs.enabled,
            aptComponent: projectRepoConfigs.aptComponent,
        })
        .from(projects)
        .innerJoin(organizations, eq(projects.organizationId, organizations.id))
        .leftJoin(
            projectRepoConfigs,
            and(
                eq(projectRepoConfigs.projectId, projects.id),
                eq(projectRepoConfigs.format, format),
            ),
        )
        .where(
            and(
                eq(organizations.slug, orgSlug),
                eq(projects.slug, projectSlug),
            ),
        )
        .limit(1);
    if (!row || !row.enabled) {
        throw ApiError.notFound("REPO_NOT_FOUND", "软件仓库不存在或未启用");
    }
    return {
        projectId: row.projectId,
        aptComponent: row.aptComponent ?? "main",
    };
}

async function resolveActiveRepoPointer(input: {
    org: string;
    project: string;
    channel: string;
    format: RepoFormat;
    repoArchKey: "__all__" | "x86_64" | "aarch64";
}): Promise<{ value: CachedRepoPointerMeta; stale: boolean }> {
    const ns = await getNamespaceVersion(`pub:ns:repo:${input.org}:${input.project}`);
    const cacheKey = `pub:repo:${input.org}:${input.project}:${input.channel}:${ns}:${input.format}:${input.repoArchKey}`;
    return getOrLoadCached<CachedRepoPointerMeta>({
        kind: `repo_${input.format}_pointer`,
        cacheable: ns !== null,
        key: cacheKey,
        ttlSeconds: 30,
        loader: async () => {
            const db = getDb();
            const proj = await loadPublicRepoProject(input.org, input.project, input.format);
            const [row] = await db
                .select({
                    channelId: channels.id,
                    publicationId: channelRepoPointers.publicationId,
                    validUntil: repoPublications.validUntil,
                })
                .from(channelRepoPointers)
                .innerJoin(channels, eq(channelRepoPointers.channelId, channels.id))
                .innerJoin(
                    repoPublications,
                    eq(channelRepoPointers.publicationId, repoPublications.id),
                )
                .where(
                    and(
                        eq(channels.projectId, proj.projectId),
                        eq(channels.slug, input.channel),
                        eq(channelRepoPointers.format, input.format),
                        eq(channelRepoPointers.repoArchKey, input.repoArchKey),
                        eq(repoPublications.state, "verified"),
                    ),
                )
                .limit(1);
            if (!row) {
                throw ApiError.notFound("REPO_SNAPSHOT_NOT_FOUND", "仓库当前频道暂无可用快照");
            }
            return {
                projectId: proj.projectId,
                channelId: row.channelId,
                publicationId: row.publicationId,
                validUntilIso: row.validUntil?.toISOString() ?? null,
                aptComponent: proj.aptComponent,
            };
        },
    });
}

function assertNotExpired(validUntilIso: string | null, format: RepoFormat): number {
    if (!validUntilIso) {
        return 60;
    }
    const remainingSeconds = Math.floor((
                                            Date.parse(validUntilIso) - Date.now()
                                        ) / 1000);
    if (remainingSeconds <= 0) {
        throw ApiError.unavailable(
            "REPO_SNAPSHOT_EXPIRED",
            format === "apt"
                ? "APT 仓库快照已超过 Valid-Until 有效期"
                : "RPM 仓库快照已过期",
        );
    }
    return Math.max(1, Math.min(60, remainingSeconds));
}

async function readPointerFile(input: {
    publicationId: string;
    logicalPath: string;
    validUntilIso: string | null;
}) {
    const db = getDb();
    const [file] = await db
        .select()
        .from(repoPublicationFiles)
        .where(
            and(
                eq(repoPublicationFiles.publicationId, input.publicationId),
                eq(repoPublicationFiles.logicalPath, input.logicalPath),
            ),
        )
        .limit(1);
    if (!file) {
        throw ApiError.notFound("REPO_FILE_NOT_FOUND", "仓库索引文件不存在");
    }
    const bytes = await readObjectBytes({
        bucket: getStorageBucket(),
        key: file.objectKey,
    });
    return {
        bytes,
        sha256: file.sha256,
        contentType: file.contentType,
        isImmutable: file.isImmutable,
        validUntilIso: input.validUntilIso,
    };
}

export async function getPublicRepoKeyring(input: {
    org: string;
    project: string;
    format: RepoFormat;
    encoding: "binary" | "armor";
}): Promise<{ bytes: Uint8Array; contentType: string }> {
    const db = getDb();
    const [proj] = await db
        .select({ id: projects.id })
        .from(projects)
        .innerJoin(organizations, eq(projects.organizationId, organizations.id))
        .where(and(eq(organizations.slug, input.org), eq(projects.slug, input.project)))
        .limit(1);
    if (!proj) {
        throw ApiError.notFound("PROJECT_NOT_FOUND", "项目不存在");
    }
    const usages: SigningKeyUsage[] =
        input.format === "apt"
            ? ["apt_repo"]
            : ["rpm_repo", "rpm_package"];
    const rows = await db
        .select({
            fingerprint: signingKeys.fingerprint,
            publicKeyDer: signingKeys.publicKeyDer,
            publicKeyArmor: signingKeys.publicKeyArmor,
        })
        .from(signingKeys)
        .where(
            and(
                eq(signingKeys.projectId, proj.id),
                inArray(signingKeys.usage, usages),
                eq(signingKeys.state, "active"),
            ),
        )
        .orderBy(desc(signingKeys.createdAt));

    const seen = new Set<string>();
    const deduped = rows.filter((row) => {
        if (seen.has(row.fingerprint)) {
            return false;
        }
        seen.add(row.fingerprint);
        return true;
    });
    if (deduped.length === 0) {
        throw ApiError.notFound("SIGNING_KEYS_MISSING", "项目暂无有效的 OpenPGP 公钥");
    }
    if (input.encoding === "binary") {
        const bytes = buildOpenPgpKeyringBinary(deduped.map((k) => k.publicKeyDer));
        return { bytes, contentType: "application/pgp-keys" };
    }
    const armors = deduped
        .map((k) => k.publicKeyArmor)
        .filter((v): v is string => typeof v === "string" && v.length > 0);
    if (armors.length === 0) {
        throw ApiError.notFound("SIGNING_KEYS_MISSING", "项目暂无 Armored OpenPGP 公钥");
    }
    const text = buildOpenPgpKeyringArmor(armors);
    return {
        bytes: Buffer.from(text, "utf8"),
        contentType: "text/plain; charset=utf-8",
    };
}

export async function getPublicAptEntryOrIndex(input: {
    org: string;
    project: string;
    channel: string;
    logicalSuffix: string;
    component?: string;
}): Promise<{
    bytes: Uint8Array;
    sha256: string;
    contentType: string;
    cacheControl: string;
    stale: boolean;
}> {
    const ptr = await resolveActiveRepoPointer({
        org: input.org,
        project: input.project,
        channel: input.channel,
        format: "apt",
        repoArchKey: "__all__",
    });
    if (input.component && input.component !== ptr.value.aptComponent) {
        throw ApiError.notFound("REPO_FILE_NOT_FOUND", "APT 组件不存在");
    }
    const maxAge = assertNotExpired(ptr.value.validUntilIso, "apt");
    const logicalPath = `dists/${input.channel}/${input.logicalSuffix}`;
    const file = await readPointerFile({
        publicationId: ptr.value.publicationId,
        logicalPath,
        validUntilIso: ptr.value.validUntilIso,
    });
    return {
        bytes: file.bytes,
        sha256: file.sha256,
        contentType: file.contentType,
        cacheControl: `public, max-age=${maxAge}, must-revalidate`,
        stale: ptr.stale,
    };
}

export async function getPublicAptByHash(input: {
    org: string;
    project: string;
    channel: string;
    component: string;
    arch: "amd64" | "arm64";
    algorithm: "SHA256" | "SHA512";
    digest: string;
}): Promise<{
    bytes: Uint8Array;
    sha256: string;
    contentType: string;
}> {
    const logicalPath = `dists/${input.channel}/${input.component}/binary-${input.arch}/by-hash/${input.algorithm}/${input.digest}`;
    const ns = await getNamespaceVersion(`pub:ns:repo:${input.org}:${input.project}`);
    const cacheKey = `pub:repo:${input.org}:${input.project}:${input.channel}:${ns}:apt:by-hash:${input.component}:${input.arch}:${input.algorithm}:${input.digest}`;
    const meta = await getOrLoadCached<CachedRepoFileMeta>({
        kind: "repo_apt_by_hash",
        cacheable: ns !== null,
        key: cacheKey,
        ttlSeconds: 300,
        loader: async () => {
            const db = getDb();
            const proj = await loadPublicRepoProject(input.org, input.project, "apt");
            if (input.component !== proj.aptComponent) {
                throw ApiError.notFound("REPO_FILE_NOT_FOUND", "APT 组件不存在");
            }
            const [row] = await db
                .select({
                    objectKey: repoPublicationFiles.objectKey,
                    sha256: repoPublicationFiles.sha256,
                    size: repoPublicationFiles.size,
                    contentType: repoPublicationFiles.contentType,
                    isImmutable: repoPublicationFiles.isImmutable,
                    validUntil: repoPublications.validUntil,
                })
                .from(repoPublicationFiles)
                .innerJoin(
                    repoPublications,
                    eq(repoPublicationFiles.publicationId, repoPublications.id),
                )
                .innerJoin(channels, eq(repoPublications.channelId, channels.id))
                .where(
                    and(
                        eq(channels.projectId, proj.projectId),
                        eq(channels.slug, input.channel),
                        eq(repoPublications.format, "apt"),
                        eq(repoPublicationFiles.logicalPath, logicalPath),
                        sql`${repoPublications.publishedAt} IS NOT NULL`,
                        sql`(${repoPublications.state} = 'verified' OR (${repoPublications.state} = 'superseded' AND (${repoPublications.deleteAfterAt} IS NULL OR ${repoPublications.deleteAfterAt} > now())))`,
                    ),
                )
                .orderBy(desc(repoPublications.publicationSequence))
                .limit(1);
            if (!row) {
                throw ApiError.notFound("REPO_FILE_NOT_FOUND", "APT by-hash 对象不存在");
            }
            return {
                objectKey: row.objectKey,
                sha256: row.sha256,
                size: row.size,
                contentType: row.contentType,
                isImmutable: row.isImmutable,
                validUntilIso: row.validUntil?.toISOString() ?? null,
            };
        },
    });
    const bytes = await readObjectBytes({
        bucket: getStorageBucket(),
        key: meta.value.objectKey,
    });
    return {
        bytes,
        sha256: meta.value.sha256,
        contentType: meta.value.contentType,
    };
}

export async function getPublicRpmRepomd(input: {
    org: string;
    project: string;
    channel: string;
    arch: "x86_64" | "aarch64";
    kind: "repomd.xml" | "repomd.xml.asc";
}): Promise<{
    bytes: Uint8Array;
    sha256: string;
    contentType: string;
    cacheControl: string;
    stale: boolean;
}> {
    const ptr = await resolveActiveRepoPointer({
        org: input.org,
        project: input.project,
        channel: input.channel,
        format: "rpm",
        repoArchKey: input.arch,
    });
    const maxAge = assertNotExpired(ptr.value.validUntilIso, "rpm");
    const file = await readPointerFile({
        publicationId: ptr.value.publicationId,
        logicalPath: `repodata/${input.kind}`,
        validUntilIso: ptr.value.validUntilIso,
    });
    return {
        bytes: file.bytes,
        sha256: file.sha256,
        contentType: file.contentType,
        cacheControl: `public, max-age=${maxAge}, must-revalidate`,
        stale: ptr.stale,
    };
}

export async function getPublicRpmRepodataFile(input: {
    org: string;
    project: string;
    channel: string;
    arch: "x86_64" | "aarch64";
    fileName: string;
}): Promise<{
    bytes: Uint8Array;
    sha256: string;
    contentType: string;
}> {
    const logicalPath = `repodata/${input.fileName}`;
    const ns = await getNamespaceVersion(`pub:ns:repo:${input.org}:${input.project}`);
    const cacheKey = `pub:repo:${input.org}:${input.project}:${input.channel}:${ns}:rpm:${input.arch}:repodata:${input.fileName}`;
    const meta = await getOrLoadCached<CachedRepoFileMeta>({
        kind: "repo_rpm_repodata",
        cacheable: ns !== null,
        key: cacheKey,
        ttlSeconds: 300,
        loader: async () => {
            const db = getDb();
            const proj = await loadPublicRepoProject(input.org, input.project, "rpm");
            const [row] = await db
                .select({
                    objectKey: repoPublicationFiles.objectKey,
                    sha256: repoPublicationFiles.sha256,
                    size: repoPublicationFiles.size,
                    contentType: repoPublicationFiles.contentType,
                    isImmutable: repoPublicationFiles.isImmutable,
                    validUntil: repoPublications.validUntil,
                })
                .from(repoPublicationFiles)
                .innerJoin(
                    repoPublications,
                    eq(repoPublicationFiles.publicationId, repoPublications.id),
                )
                .innerJoin(channels, eq(repoPublications.channelId, channels.id))
                .where(
                    and(
                        eq(channels.projectId, proj.projectId),
                        eq(channels.slug, input.channel),
                        eq(repoPublications.format, "rpm"),
                        eq(repoPublications.repoArch, input.arch),
                        eq(repoPublicationFiles.logicalPath, logicalPath),
                        sql`${repoPublications.publishedAt} IS NOT NULL`,
                        sql`(${repoPublications.state} = 'verified' OR (${repoPublications.state} = 'superseded' AND (${repoPublications.deleteAfterAt} IS NULL OR ${repoPublications.deleteAfterAt} > now())))`,
                    ),
                )
                .orderBy(desc(repoPublications.publicationSequence))
                .limit(1);
            if (!row) {
                throw ApiError.notFound("REPO_FILE_NOT_FOUND", "RPM repodata 文件不存在");
            }
            return {
                objectKey: row.objectKey,
                sha256: row.sha256,
                size: row.size,
                contentType: row.contentType,
                isImmutable: row.isImmutable,
                validUntilIso: row.validUntil?.toISOString() ?? null,
            };
        },
    });
    const bytes = await readObjectBytes({
        bucket: getStorageBucket(),
        key: meta.value.objectKey,
    });
    return {
        bytes,
        sha256: meta.value.sha256,
        contentType: meta.value.contentType,
    };
}

export async function resolvePublicRepoPackageDownload(input: {
    org: string;
    project: string;
    format: RepoFormat;
    fileName: string;
    aptComponent?: string;
    aptPrefix?: string;
    aptPackageName?: string;
    rpmArch?: "x86_64" | "aarch64";
}): Promise<
    | { kind: "redirect"; location: string }
    | { kind: "bytes"; bytes: Uint8Array; contentType: string; sha256: string }
> {
    const db = getDb();
    const proj = await loadPublicRepoProject(input.org, input.project, input.format);
    if (input.format === "apt") {
        if (input.aptComponent && input.aptComponent !== proj.aptComponent) {
            throw ApiError.notFound("REPO_PACKAGE_NOT_FOUND", "APT 组件不匹配");
        }
        if (
            input.aptPackageName &&
            input.aptPrefix &&
            aptPoolPrefix(input.aptPackageName) !== input.aptPrefix
        ) {
            throw ApiError.notFound("REPO_PACKAGE_NOT_FOUND", "APT Pool 路径不匹配");
        }
    }

    const [pkg] = await db
        .select()
        .from(repoPackages)
        .where(
            and(
                eq(repoPackages.projectId, proj.projectId),
                eq(repoPackages.format, input.format),
                eq(repoPackages.fileName, input.fileName),
                ...(
                    input.aptPackageName
                        ? [eq(repoPackages.packageName, input.aptPackageName)]
                        : []
                ),
                ...(
                    input.rpmArch
                        ? [eq(repoPackages.repoArch, input.rpmArch)]
                        : []
                ),
                sql`(${repoPackages.state} = 'verified' OR (${repoPackages.state} = 'retired' AND (${repoPackages.deleteAfterAt} IS NULL OR ${repoPackages.deleteAfterAt} > now())))`,
            ),
        )
        .orderBy(desc(repoPackages.createdAt))
        .limit(1);

    if (!pkg || !pkg.objectKey || !pkg.verifiedSha256) {
        throw ApiError.notFound("REPO_PACKAGE_NOT_FOUND", "软件包不存在或已过保留期");
    }

    const redirectUrl = publicObjectUrl(pkg.objectKey);
    if (redirectUrl) {
        return { kind: "redirect", location: redirectUrl };
    }
    const bytes = await readObjectBytes({
        bucket: getStorageBucket(),
        key: pkg.objectKey,
    });
    return {
        kind: "bytes",
        bytes,
        contentType: "application/octet-stream",
        sha256: pkg.verifiedSha256,
    };
}
