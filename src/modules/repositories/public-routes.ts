import type { AppEnv } from "@/infrastructure/http/middleware";
import { errorResponses } from "@/infrastructure/http/schemas";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import type { Context } from "hono";

import {
    getPublicAptByHash,
    getPublicAptEntryOrIndex,
    getPublicRepoKeyring,
    getPublicRpmRepodataFile,
    getPublicRpmRepomd,
    resolvePublicRepoPackageDownload,
} from "./public-service";

const tags = ["Repositories"];

const PublicParamsSchema = z.object({
    org: z.string().min(1).max(63),
    project: z.string().min(1).max(63),
});

const slugParam = z.string().min(1).max(63);
const componentParam = z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/);
const debBinaryArchParam = z.enum(["binary-amd64", "binary-arm64"]);
const rpmArchParam = z.enum(["x86_64", "aarch64"]);
const safeFileParam = z.string().regex(/^[A-Za-z0-9._+-]{1,255}$/);

const aptKeyBinaryRoute = createRoute({
    method: "get",
    path: "/{org}/{project}/deb/key.gpg",
    tags,
    operationId: "getPublicAptKeyBinary",
    summary: "获取 APT 二进制 OpenPGP 公钥环 (Signed-By)",
    request: { params: PublicParamsSchema },
    responses: {
        200: {
            description: "二进制 OpenPGP 公钥环",
            content: { "application/pgp-keys": { schema: z.string() } },
        },
        ...errorResponses,
    },
});

const aptKeyArmorRoute = createRoute({
    method: "get",
    path: "/{org}/{project}/deb/key.asc",
    tags,
    operationId: "getPublicAptKeyArmor",
    summary: "获取 APT ASCII-Armored OpenPGP 公钥环",
    request: { params: PublicParamsSchema },
    responses: {
        200: {
            description: "Armored OpenPGP 公钥",
            content: { "text/plain": { schema: z.string() } },
        },
        ...errorResponses,
    },
});

const aptReleaseRoute = createRoute({
    method: "get",
    path: "/{org}/{project}/deb/dists/{channel}/Release",
    tags,
    operationId: "getPublicAptRelease",
    summary: "获取 APT Release 元数据索引",
    request: { params: PublicParamsSchema.extend({ channel: slugParam }) },
    responses: {
        200: {
            description: "APT Release 文件",
            content: { "text/plain": { schema: z.string() } },
        },
        ...errorResponses,
    },
});

const aptReleaseGpgRoute = createRoute({
    method: "get",
    path: "/{org}/{project}/deb/dists/{channel}/Release.gpg",
    tags,
    operationId: "getPublicAptReleaseGpg",
    summary: "获取 APT Release.gpg 分离 OpenPGP 签名",
    request: { params: PublicParamsSchema.extend({ channel: slugParam }) },
    responses: {
        200: {
            description: "APT Release.gpg",
            content: { "application/pgp-signature": { schema: z.string() } },
        },
        ...errorResponses,
    },
});

const aptInReleaseRoute = createRoute({
    method: "get",
    path: "/{org}/{project}/deb/dists/{channel}/InRelease",
    tags,
    operationId: "getPublicAptInRelease",
    summary: "获取 APT InRelease 明文签名索引",
    request: { params: PublicParamsSchema.extend({ channel: slugParam }) },
    responses: {
        200: {
            description: "APT InRelease",
            content: { "text/plain": { schema: z.string() } },
        },
        ...errorResponses,
    },
});

const aptByHashRoute = createRoute({
    method: "get",
    path: "/{org}/{project}/deb/dists/{channel}/{component}/{binaryArch}/by-hash/{algorithm}/{digest}",
    tags,
    operationId: "getPublicAptByHash",
    summary: "获取 APT 不可变 by-hash 索引文件",
    request: {
        params: PublicParamsSchema.extend({
            channel: slugParam,
            component: componentParam,
            binaryArch: debBinaryArchParam,
            algorithm: z.enum(["SHA256", "SHA512"]),
            digest: z.string().regex(/^(?:[0-9a-f]{64}|[0-9a-f]{128})$/),
        }),
    },
    responses: {
        200: {
            description: "不可变 Packages 索引文件",
            content: { "application/octet-stream": { schema: z.string() } },
        },
        ...errorResponses,
    },
});

const aptPackagesRoute = createRoute({
    method: "get",
    path: "/{org}/{project}/deb/dists/{channel}/{component}/{binaryArch}/{file}",
    tags,
    operationId: "getPublicAptPackagesIndex",
    summary: "获取 APT Packages / Packages.gz / Packages.xz 索引",
    request: {
        params: PublicParamsSchema.extend({
            channel: slugParam,
            component: componentParam,
            binaryArch: debBinaryArchParam,
            file: z.enum(["Packages", "Packages.gz", "Packages.xz"]),
        }),
    },
    responses: {
        200: {
            description: "APT Packages 索引文件",
            content: { "application/octet-stream": { schema: z.string() } },
        },
        ...errorResponses,
    },
});

const aptPoolPackageRoute = createRoute({
    method: "get",
    path: "/{org}/{project}/deb/pool/{component}/{prefix}/{pkg}/{fileName}",
    tags,
    operationId: "getPublicAptPoolPackage",
    summary: "下载 APT .deb 安装包（CDN 302 不可变重定向）",
    request: {
        params: PublicParamsSchema.extend({
            component: componentParam,
            prefix: z.string().regex(/^[a-z0-9+._-]{1,8}$/),
            pkg: z.string().regex(/^[a-z0-9][a-z0-9+._-]{0,127}$/),
            fileName: safeFileParam,
        }),
    },
    responses: {
        302: { description: "重定向到不可变对象存储" },
        200: {
            description: "安装包字节流（未配置 S3_PUBLIC_BASE_URL 时回退直传）",
            content: { "application/octet-stream": { schema: z.string() } },
        },
        ...errorResponses,
    },
});

const rpmKeyArmorRoute = createRoute({
    method: "get",
    path: "/{org}/{project}/rpm/key.asc",
    tags,
    operationId: "getPublicRpmKeyArmor",
    summary: "获取 RPM Armored OpenPGP 公钥环（含仓库元数据与包体签名公钥）",
    request: { params: PublicParamsSchema },
    responses: {
        200: {
            description: "Armored OpenPGP 公钥",
            content: { "text/plain": { schema: z.string() } },
        },
        ...errorResponses,
    },
});

const rpmRepomdRoute = createRoute({
    method: "get",
    path: "/{org}/{project}/rpm/{channel}/{arch}/repodata/repomd.xml",
    tags,
    operationId: "getPublicRpmRepomd",
    summary: "获取 RPM repomd.xml 元数据入口",
    request: {
        params: PublicParamsSchema.extend({
            channel: slugParam,
            arch: rpmArchParam,
        }),
    },
    responses: {
        200: {
            description: "RPM repomd.xml",
            content: { "application/xml": { schema: z.string() } },
        },
        ...errorResponses,
    },
});

const rpmRepomdAscRoute = createRoute({
    method: "get",
    path: "/{org}/{project}/rpm/{channel}/{arch}/repodata/repomd.xml.asc",
    tags,
    operationId: "getPublicRpmRepomdAsc",
    summary: "获取 RPM repomd.xml.asc 单签 OpenPGP 签名",
    request: {
        params: PublicParamsSchema.extend({
            channel: slugParam,
            arch: rpmArchParam,
        }),
    },
    responses: {
        200: {
            description: "RPM repomd.xml.asc",
            content: { "application/pgp-signature": { schema: z.string() } },
        },
        ...errorResponses,
    },
});

const rpmRepodataFileRoute = createRoute({
    method: "get",
    path: "/{org}/{project}/rpm/{channel}/{arch}/repodata/{file}",
    tags,
    operationId: "getPublicRpmRepodataFile",
    summary: "获取不可变 RPM repodata 文件",
    request: {
        params: PublicParamsSchema.extend({
            channel: slugParam,
            arch: rpmArchParam,
            file: safeFileParam,
        }),
    },
    responses: {
        200: {
            description: "不可变 RPM repodata 文件",
            content: { "application/octet-stream": { schema: z.string() } },
        },
        ...errorResponses,
    },
});

const rpmPackageRoute = createRoute({
    method: "get",
    path: "/{org}/{project}/rpm/{channel}/{arch}/Packages/{fileName}",
    tags,
    operationId: "getPublicRpmPackage",
    summary: "下载 RPM .rpm 安装包（CDN 302 不可变重定向）",
    request: {
        params: PublicParamsSchema.extend({
            channel: slugParam,
            arch: rpmArchParam,
            fileName: safeFileParam,
        }),
    },
    responses: {
        302: { description: "重定向到不可变对象存储" },
        200: {
            description: "安装包字节流（未配置 S3_PUBLIC_BASE_URL 时回退直传）",
            content: { "application/octet-stream": { schema: z.string() } },
        },
        ...errorResponses,
    },
});

function buildPublicHeaders(input: {
    contentType: string;
    sha256: string;
    cacheControl: string;
    stale?: boolean;
}): Record<string, string> {
    const headers: Record<string, string> = {
        "content-type": input.contentType,
        "content-digest": `sha-256=:${Buffer.from(input.sha256, "hex").toString("base64")}:`,
        etag: `"${input.sha256}"`,
        "cache-control": input.cacheControl,
        "x-content-type-options": "nosniff",
    };
    if (input.stale) {
        headers.warning = "110 - \"Response is Stale\"";
    }
    return headers;
}

export function createRepositoryPublicRoutes() {
    const app = new OpenAPIHono<AppEnv>();

    app.openapi(
        aptKeyBinaryRoute,
        (
            async (c: Context<AppEnv>) => {
                const { org, project } = c.req.param();
                const res = await getPublicRepoKeyring({
                    org: org!,
                    project: project!,
                    format: "apt",
                    encoding: "binary",
                });
                return new Response(new Uint8Array(res.bytes), {
                    status: 200,
                    headers: {
                        "content-type": res.contentType,
                        "cache-control": "public, max-age=300, must-revalidate",
                        "x-content-type-options": "nosniff",
                    },
                });
            }
        ) as never,
    );

    app.openapi(
        aptKeyArmorRoute,
        (
            async (c: Context<AppEnv>) => {
                const { org, project } = c.req.param();
                const res = await getPublicRepoKeyring({
                    org: org!,
                    project: project!,
                    format: "apt",
                    encoding: "armor",
                });
                return new Response(new Uint8Array(res.bytes), {
                    status: 200,
                    headers: {
                        "content-type": res.contentType,
                        "cache-control": "public, max-age=300, must-revalidate",
                        "x-content-type-options": "nosniff",
                    },
                });
            }
        ) as never,
    );

    app.openapi(
        aptReleaseRoute,
        (
            async (c: Context<AppEnv>) => {
                const { org, project, channel } = c.req.param();
                const res = await getPublicAptEntryOrIndex({
                    org: org!,
                    project: project!,
                    channel: channel!,
                    logicalSuffix: "Release",
                });
                return new Response(new Uint8Array(res.bytes), {
                    status: 200,
                    headers: buildPublicHeaders(res),
                });
            }
        ) as never,
    );

    app.openapi(
        aptReleaseGpgRoute,
        (
            async (c: Context<AppEnv>) => {
                const { org, project, channel } = c.req.param();
                const res = await getPublicAptEntryOrIndex({
                    org: org!,
                    project: project!,
                    channel: channel!,
                    logicalSuffix: "Release.gpg",
                });
                return new Response(new Uint8Array(res.bytes), {
                    status: 200,
                    headers: buildPublicHeaders(res),
                });
            }
        ) as never,
    );

    app.openapi(
        aptInReleaseRoute,
        (
            async (c: Context<AppEnv>) => {
                const { org, project, channel } = c.req.param();
                const res = await getPublicAptEntryOrIndex({
                    org: org!,
                    project: project!,
                    channel: channel!,
                    logicalSuffix: "InRelease",
                });
                return new Response(new Uint8Array(res.bytes), {
                    status: 200,
                    headers: buildPublicHeaders(res),
                });
            }
        ) as never,
    );

    app.openapi(
        aptByHashRoute,
        (
            async (c: Context<AppEnv>) => {
                const {
                    org,
                    project,
                    channel,
                    component,
                    binaryArch,
                    algorithm,
                    digest,
                } = c.req.param();
                const res = await getPublicAptByHash({
                    org: org!,
                    project: project!,
                    channel: channel!,
                    component: component!,
                    arch: binaryArch === "binary-amd64"
                        ? "amd64"
                        : "arm64",
                    algorithm: algorithm === "SHA512"
                        ? "SHA512"
                        : "SHA256",
                    digest: digest!,
                });
                return new Response(new Uint8Array(res.bytes), {
                    status: 200,
                    headers: buildPublicHeaders({
                        ...res,
                        cacheControl: "public, max-age=31536000, immutable",
                    }),
                });
            }
        ) as never,
    );

    app.openapi(
        aptPackagesRoute,
        (
            async (c: Context<AppEnv>) => {
                const { org, project, channel, component, binaryArch, file } = c.req.param();
                const arch = binaryArch === "binary-amd64"
                    ? "amd64"
                    : "arm64";
                const res = await getPublicAptEntryOrIndex({
                    org: org!,
                    project: project!,
                    channel: channel!,
                    component: component!,
                    logicalSuffix: `${component}/binary-${arch}/${file}`,
                });
                return new Response(new Uint8Array(res.bytes), {
                    status: 200,
                    headers: buildPublicHeaders(res),
                });
            }
        ) as never,
    );

    app.openapi(
        aptPoolPackageRoute,
        (
            async (c: Context<AppEnv>) => {
                const { org, project, component, prefix, pkg, fileName } = c.req.param();
                const res = await resolvePublicRepoPackageDownload({
                    org: org!,
                    project: project!,
                    format: "apt",
                    fileName: fileName!,
                    aptComponent: component!,
                    aptPrefix: prefix!,
                    aptPackageName: pkg!,
                });
                if (res.kind === "redirect") {
                    return c.redirect(res.location, 302);
                }
                return new Response(new Uint8Array(res.bytes), {
                    status: 200,
                    headers: buildPublicHeaders({
                        ...res,
                        cacheControl: "public, max-age=31536000, immutable",
                    }),
                });
            }
        ) as never,
    );

    app.openapi(
        rpmKeyArmorRoute,
        (
            async (c: Context<AppEnv>) => {
                const { org, project } = c.req.param();
                const res = await getPublicRepoKeyring({
                    org: org!,
                    project: project!,
                    format: "rpm",
                    encoding: "armor",
                });
                return new Response(new Uint8Array(res.bytes), {
                    status: 200,
                    headers: {
                        "content-type": res.contentType,
                        "cache-control": "public, max-age=300, must-revalidate",
                        "x-content-type-options": "nosniff",
                    },
                });
            }
        ) as never,
    );

    app.openapi(
        rpmRepomdRoute,
        (
            async (c: Context<AppEnv>) => {
                const { org, project, channel, arch } = c.req.param();
                const res = await getPublicRpmRepomd({
                    org: org!,
                    project: project!,
                    channel: channel!,
                    arch: arch as "x86_64" | "aarch64",
                    kind: "repomd.xml",
                });
                return new Response(new Uint8Array(res.bytes), {
                    status: 200,
                    headers: buildPublicHeaders(res),
                });
            }
        ) as never,
    );

    app.openapi(
        rpmRepomdAscRoute,
        (
            async (c: Context<AppEnv>) => {
                const { org, project, channel, arch } = c.req.param();
                const res = await getPublicRpmRepomd({
                    org: org!,
                    project: project!,
                    channel: channel!,
                    arch: arch as "x86_64" | "aarch64",
                    kind: "repomd.xml.asc",
                });
                return new Response(new Uint8Array(res.bytes), {
                    status: 200,
                    headers: buildPublicHeaders(res),
                });
            }
        ) as never,
    );

    app.openapi(
        rpmRepodataFileRoute,
        (
            async (c: Context<AppEnv>) => {
                const { org, project, channel, arch, file } = c.req.param();
                const res = await getPublicRpmRepodataFile({
                    org: org!,
                    project: project!,
                    channel: channel!,
                    arch: arch as "x86_64" | "aarch64",
                    fileName: file!,
                });
                return new Response(new Uint8Array(res.bytes), {
                    status: 200,
                    headers: buildPublicHeaders({
                        ...res,
                        cacheControl: "public, max-age=31536000, immutable",
                    }),
                });
            }
        ) as never,
    );

    app.openapi(
        rpmPackageRoute,
        (
            async (c: Context<AppEnv>) => {
                const { org, project, arch, fileName } = c.req.param();
                const res = await resolvePublicRepoPackageDownload({
                    org: org!,
                    project: project!,
                    format: "rpm",
                    rpmArch: arch as "x86_64" | "aarch64",
                    fileName: fileName!,
                });
                if (res.kind === "redirect") {
                    return c.redirect(res.location, 302);
                }
                return new Response(new Uint8Array(res.bytes), {
                    status: 200,
                    headers: buildPublicHeaders({
                        ...res,
                        cacheControl: "public, max-age=31536000, immutable",
                    }),
                });
            }
        ) as never,
    );

    return app;
}
