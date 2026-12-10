import { getEnv } from "@/infrastructure/env";
import { execFile } from "node:child_process";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const MAX_ARCHIVE_FILES = 50_000;
const MAX_UNCOMPRESSED_BYTES = 2 * 1024 * 1024 * 1024;
const INSPECT_TIMEOUT_MS = 30_000;
const INSPECT_MAX_BUFFER = 16 * 1024 * 1024;

const DEB_ALLOWED_ARCHES = new Set(["amd64", "arm64", "all"]);
const RPM_ALLOWED_ARCHES = new Set(["x86_64", "aarch64", "noarch"]);
const PACKAGE_NAME_REGEX = /^[a-z0-9][a-z0-9+._-]{0,127}$/;
const VERSION_REGEX = /^[0-9A-Za-z.+:~_-]{1,128}$/;

export class PackageInspectionError extends Error {
    constructor(
        readonly code: string,
        message: string,
    ) {
        super(message);
        this.name = "PackageInspectionError";
    }
}

export type InspectedRepoPackage = {
    format: "apt" | "rpm";
    packageName: string;
    packageVersion: string;
    epoch: string | null;
    releaseTag: string | null;
    repoArch: "amd64" | "arm64" | "x86_64" | "aarch64";
    packageArch: string;
    controlMetadata: Record<string, unknown>;
    rpmSigFingerprints: string[];
    fileCount: number;
    uncompressedBytes: number;
};

function sanitizeSingleLineValue(field: string, value: string): string {
    if (/[\r\n\0]/.test(value)) {
        throw new PackageInspectionError(
            "REPO_PACKAGE_CONTROL_INVALID",
            `软件包元数据字段 ${field} 包含非法换行或空字节`,
        );
    }
    return value.trim();
}

function assertSafeArchiveEntryPath(entryPath: string): void {
    const cleaned = entryPath.trim();
    if (!cleaned) {
        return;
    }
    if (cleaned.includes("\0") || cleaned.includes("\\") || /[\r\n]/.test(cleaned)) {
        throw new PackageInspectionError(
            "REPO_PACKAGE_PATH_UNSAFE",
            "软件包内容包含非法路径字符",
        );
    }
    const withoutDotPrefix = cleaned.replace(/^\.\//, "");
    const segments = withoutDotPrefix.split("/");
    if (segments.some((seg) => seg === "..")) {
        throw new PackageInspectionError(
            "REPO_PACKAGE_PATH_TRAVERSAL",
            "软件包包含目录穿越路径 (..)",
        );
    }
}

export function parseDebControlStanza(raw: string): Record<string, string> {
    if (raw.includes("\0") || raw.includes("\r")) {
        throw new PackageInspectionError(
            "REPO_PACKAGE_CONTROL_INVALID",
            "deb Control 元数据包含非法 CR 或空字节",
        );
    }
    const fields: Record<string, string> = {};
    let currentKey: string | null = null;
    const lines = raw.split("\n");
    for (const line of lines) {
        if (!line.trim()) {
            continue;
        }
        if (line.startsWith(" ") || line.startsWith("\t")) {
            if (!currentKey) {
                throw new PackageInspectionError(
                    "REPO_PACKAGE_CONTROL_INVALID",
                    "deb Control 格式错误（无归属续行）",
                );
            }
            fields[currentKey] = `${fields[currentKey]}\n${line}`;
            continue;
        }
        const colonIdx = line.indexOf(":");
        if (colonIdx <= 0) {
            throw new PackageInspectionError(
                "REPO_PACKAGE_CONTROL_INVALID",
                "deb Control 字段格式不合法",
            );
        }
        const key = line.slice(0, colonIdx).trim();
        const value = line.slice(colonIdx + 1).trim();
        if (!/^[A-Za-z0-9-]+$/.test(key)) {
            throw new PackageInspectionError(
                "REPO_PACKAGE_CONTROL_INVALID",
                `deb Control 字段名不合法: ${key}`,
            );
        }
        fields[key] = value;
        currentKey = key;
    }
    return fields;
}

export function parseTarListing(listing: string): {
    fileCount: number;
    uncompressedBytes: number;
} {
    const lines = listing
        .split(/\r?\n/)
        .map((line) => line.trimEnd())
        .filter((line) => line.length > 0);
    if (lines.length > MAX_ARCHIVE_FILES) {
        throw new PackageInspectionError(
            "REPO_PACKAGE_TOO_MANY_FILES",
            `软件包文件数超过上限 (${MAX_ARCHIVE_FILES})`,
        );
    }
    let totalBytes = 0;
    for (const line of lines) {
        // GNU/dpkg tar -tv format: perms owner/group size date time path [-> link]
        const match = line.match(
            /^[dlcbps-][rwxstST-]{9}\s+\S+\s+(\d+)\s+\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(?::\d{2})?\s+(.+)$/,
        );
        if (!match) {
            throw new PackageInspectionError(
                "REPO_PACKAGE_CONTENTS_INVALID",
                "无法解析 .deb 文件列表项",
            );
        }
        const size = Number(match[1]);
        if (!Number.isSafeInteger(size) || size < 0) {
            throw new PackageInspectionError(
                "REPO_PACKAGE_CONTENTS_INVALID",
                ".deb 文件条目大小不合法",
            );
        }
        totalBytes += size;
        if (totalBytes > MAX_UNCOMPRESSED_BYTES) {
            throw new PackageInspectionError(
                "REPO_PACKAGE_TOO_LARGE",
                "软件包解压后总大小超过 2 GiB 安全限制",
            );
        }
        let pathPart = match[2]!;
        const arrowIdx = pathPart.indexOf(" -> ");
        if (arrowIdx >= 0) {
            pathPart = pathPart.slice(0, arrowIdx);
        }
        const hardlinkIdx = pathPart.indexOf(" link to ");
        if (hardlinkIdx >= 0) {
            assertSafeArchiveEntryPath(pathPart.slice(hardlinkIdx + " link to ".length));
            pathPart = pathPart.slice(0, hardlinkIdx);
        }
        assertSafeArchiveEntryPath(pathPart);
    }
    return { fileCount: lines.length, uncompressedBytes: totalBytes };
}

async function runTool(
    bin: string,
    args: string[],
): Promise<{ stdout: string; stderr: string }> {
    try {
        const result = await execFileAsync(bin, args, {
            timeout: INSPECT_TIMEOUT_MS,
            maxBuffer: INSPECT_MAX_BUFFER,
            env: { ...process.env, LC_ALL: "C", LANG: "C" },
        });
        return {
            stdout: result.stdout ?? "",
            stderr: result.stderr ?? "",
        };
    } catch (error) {
        const err = error as Error & { stderr?: string; killed?: boolean };
        if (err.killed) {
            throw new PackageInspectionError(
                "REPO_PACKAGE_INSPECT_TIMEOUT",
                `${bin} 执行超时`,
            );
        }
        const detail = err.stderr?.trim() || err.message;
        throw new PackageInspectionError(
            "REPO_PACKAGE_INSPECT_FAILED",
            `${bin} 校验失败: ${detail}`,
        );
    }
}

export async function inspectDebPackage(input: {
    filePath: string;
    expectedRepoArch: "amd64" | "arm64";
    allowedPackageNames: string[];
}): Promise<InspectedRepoPackage> {
    const dpkgDeb = getEnv().DPKG_DEB_PATH;
    const { stdout: controlRaw } = await runTool(dpkgDeb, ["--field", input.filePath]);
    const fields = parseDebControlStanza(controlRaw);

    const packageName = sanitizeSingleLineValue("Package", fields.Package ?? "");
    const packageVersion = sanitizeSingleLineValue("Version", fields.Version ?? "");
    const debArch = sanitizeSingleLineValue("Architecture", fields.Architecture ?? "");

    if (!PACKAGE_NAME_REGEX.test(packageName)) {
        throw new PackageInspectionError(
            "REPO_PACKAGE_NAME_INVALID",
            `不合法的 deb 包名: ${packageName}`,
        );
    }
    if (!input.allowedPackageNames.includes(packageName)) {
        throw new PackageInspectionError(
            "REPO_PACKAGE_NAME_NOT_ALLOWED",
            `包名 ${packageName} 不在项目允许白名单内`,
        );
    }
    if (!VERSION_REGEX.test(packageVersion)) {
        throw new PackageInspectionError(
            "REPO_PACKAGE_VERSION_INVALID",
            `不合法的 deb 版本号: ${packageVersion}`,
        );
    }
    if (!DEB_ALLOWED_ARCHES.has(debArch)) {
        throw new PackageInspectionError(
            "REPO_PACKAGE_ARCH_INVALID",
            `不支持的 deb 架构: ${debArch}`,
        );
    }
    if (debArch !== "all" && debArch !== input.expectedRepoArch) {
        throw new PackageInspectionError(
            "REPO_PACKAGE_ARCH_MISMATCH",
            `deb 架构 (${debArch}) 与目标架构 (${input.expectedRepoArch}) 不匹配`,
        );
    }
    if (fields["Installed-Size"]) {
        const kb = Number(fields["Installed-Size"]);
        if (!Number.isFinite(kb) || kb < 0 || kb * 1024 > MAX_UNCOMPRESSED_BYTES) {
            throw new PackageInspectionError(
                "REPO_PACKAGE_TOO_LARGE",
                "deb 安装后声明大小不合法或超过限制",
            );
        }
    }

    const { stdout: contentsRaw } = await runTool(dpkgDeb, ["--contents", input.filePath]);
    const { fileCount, uncompressedBytes } = parseTarListing(contentsRaw);

    const controlMetadata: Record<string, unknown> = {
        Package: packageName,
        Version: packageVersion,
        Architecture: debArch,
    };
    for (const key of [
        "Section",
        "Priority",
        "Maintainer",
        "Installed-Size",
        "Depends",
        "Pre-Depends",
        "Recommends",
        "Suggests",
        "Conflicts",
        "Provides",
        "Replaces",
        "Homepage",
    ]) {
        if (fields[key]) {
            controlMetadata[key] = sanitizeSingleLineValue(key, fields[key]!);
        }
    }
    if (fields.Description) {
        controlMetadata.Description = fields.Description;
    }

    return {
        format: "apt",
        packageName,
        packageVersion,
        epoch: null,
        releaseTag: null,
        repoArch: input.expectedRepoArch,
        packageArch: debArch,
        controlMetadata,
        rpmSigFingerprints: [],
        fileCount,
        uncompressedBytes,
    };
}

export async function inspectRpmPackage(input: {
    filePath: string;
    expectedRepoArch: "x86_64" | "aarch64";
    allowedPackageNames: string[];
    trustedKeys: Array<{ fingerprint: string; publicKeyArmor: string }>;
    requirePackageSig: boolean;
}): Promise<InspectedRepoPackage> {
    const env = getEnv();
    const { stdout: metaOut } = await runTool(env.RPM_PATH, [
        "-qp",
        "--nosignature",
        "--nodigest",
        "--qf",
        "%{NAME}\t%{VERSION}\t%{RELEASE}\t%{ARCH}\t%{EPOCHNUM}\t%{SIZE}\n",
        input.filePath,
    ]);
    const parts = metaOut.trim().split("\t");
    if (parts.length < 6) {
        throw new PackageInspectionError(
            "REPO_PACKAGE_CONTROL_INVALID",
            "无法读取 RPM 包头元数据",
        );
    }
    const [rawName, rawVersion, rawRelease, rawArch, rawEpoch, rawSize] = parts;
    const packageName = sanitizeSingleLineValue("NAME", rawName ?? "");
    const version = sanitizeSingleLineValue("VERSION", rawVersion ?? "");
    const releaseTag = sanitizeSingleLineValue("RELEASE", rawRelease ?? "");
    const rpmArch = sanitizeSingleLineValue("ARCH", rawArch ?? "");
    const epochNum = sanitizeSingleLineValue("EPOCHNUM", rawEpoch ?? "0");
    const declaredUncompressed = Number(rawSize);

    if (!PACKAGE_NAME_REGEX.test(packageName)) {
        throw new PackageInspectionError(
            "REPO_PACKAGE_NAME_INVALID",
            `不合法的 RPM 包名: ${packageName}`,
        );
    }
    if (!input.allowedPackageNames.includes(packageName)) {
        throw new PackageInspectionError(
            "REPO_PACKAGE_NAME_NOT_ALLOWED",
            `包名 ${packageName} 不在项目允许白名单内`,
        );
    }
    if (!VERSION_REGEX.test(version) || !VERSION_REGEX.test(releaseTag)) {
        throw new PackageInspectionError(
            "REPO_PACKAGE_VERSION_INVALID",
            `不合法的 RPM 版本号: ${version}-${releaseTag}`,
        );
    }
    if (!RPM_ALLOWED_ARCHES.has(rpmArch)) {
        throw new PackageInspectionError(
            "REPO_PACKAGE_ARCH_INVALID",
            `不支持的 RPM 架构: ${rpmArch}`,
        );
    }
    if (rpmArch !== "noarch" && rpmArch !== input.expectedRepoArch) {
        throw new PackageInspectionError(
            "REPO_PACKAGE_ARCH_MISMATCH",
            `RPM 架构 (${rpmArch}) 与目标架构 (${input.expectedRepoArch}) 不匹配`,
        );
    }
    if (!Number.isSafeInteger(declaredUncompressed) || declaredUncompressed < 0
        || declaredUncompressed > MAX_UNCOMPRESSED_BYTES) {
        throw new PackageInspectionError(
            "REPO_PACKAGE_TOO_LARGE",
            "RPM 包解压大小超过 2 GiB 安全限制",
        );
    }

    const { stdout: fileListOut } = await runTool(env.RPM_PATH, [
        "-qp",
        "--nosignature",
        "--nodigest",
        "-l",
        input.filePath,
    ]);
    const fileLines = fileListOut
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0 && line !== "(contains no files)");
    if (fileLines.length > MAX_ARCHIVE_FILES) {
        throw new PackageInspectionError(
            "REPO_PACKAGE_TOO_MANY_FILES",
            `RPM 文件数超过上限 (${MAX_ARCHIVE_FILES})`,
        );
    }
    for (const fileLine of fileLines) {
        assertSafeArchiveEntryPath(fileLine);
    }

    const matchedFingerprints: string[] = [];
    if (input.requirePackageSig) {
        if (input.trustedKeys.length === 0) {
            throw new PackageInspectionError(
                "SIGNING_KEYS_MISSING",
                "项目尚未登记任何有效的 rpm_package OpenPGP 公钥",
            );
        }
        const workDir = await mkdtemp(join(tmpdir(), "apiv3-rpmdb-"));
        try {
            await chmod(workDir, 0o700);
            const dbPath = join(workDir, "rpmdb");
            for (let i = 0; i < input.trustedKeys.length; i += 1) {
                const key = input.trustedKeys[i]!;
                const keyPath = join(workDir, `key-${i}.asc`);
                await writeFile(keyPath, key.publicKeyArmor, "utf8");
                await runTool(env.RPMKEYS_PATH, ["--dbpath", dbPath, "--import", keyPath]);
            }

            let checksigOut: string;
            try {
                const res = await execFileAsync(
                    env.RPMKEYS_PATH,
                    [
                        "--dbpath",
                        dbPath,
                        "--define",
                        "_pkgverify_level all",
                        "-K",
                        "-v",
                        input.filePath,
                    ],
                    {
                        timeout: INSPECT_TIMEOUT_MS,
                        maxBuffer: INSPECT_MAX_BUFFER,
                        env: { ...process.env, LC_ALL: "C", LANG: "C" },
                    },
                );
                checksigOut = `${res.stdout ?? ""}\n${res.stderr ?? ""}`;
            } catch (error) {
                const err = error as Error & { stdout?: string; stderr?: string };
                const detail = `${err.stdout ?? ""}\n${err.stderr ?? ""}`.trim() || err.message;
                throw new PackageInspectionError(
                    "RPM_PACKAGE_SIGNATURE_INVALID",
                    `RPM 包体签名校验失败: ${detail}`,
                );
            }

            const sigLines = checksigOut
                .split(/\r?\n/)
                .map((line) => line.trim())
                .filter((line) => /signature|digest/i.test(line));
            const hasWeakAlgo = sigLines.some((line) =>
                /\b(SHA1|MD5|DSA)\b/i.test(line) && /: OK$/i.test(line),
            );
            if (hasWeakAlgo) {
                throw new PackageInspectionError(
                    "RPM_PACKAGE_WEAK_SIGNATURE",
                    "RPM 包体包含弱算法（SHA-1 / MD5 / DSA）签名，已拒绝",
                );
            }
            const hasVerifiedSig = sigLines.some(
                (line) => /signature/i.test(line) && /: OK$/i.test(line),
            );
            if (!hasVerifiedSig) {
                throw new PackageInspectionError(
                    "RPM_PACKAGE_SIGNATURE_MISSING",
                    "RPM 包体缺少有效的 OpenPGP 签名",
                );
            }

            // Record trusted key fingerprints whose 16-char short ID appears in rpmkeys output.
            for (const line of sigLines) {
                if (!/signature/i.test(line) || !/: OK$/i.test(line)) {
                    continue;
                }
                const keyIdMatch = line.match(/key ID\s+([0-9a-f]{8,64})/i);
                if (keyIdMatch) {
                    const reportedId = keyIdMatch[1]!.toLowerCase();
                    for (const key of input.trustedKeys) {
                        if (key.fingerprint.toLowerCase().endsWith(reportedId)) {
                            if (!matchedFingerprints.includes(key.fingerprint)) {
                                matchedFingerprints.push(key.fingerprint);
                            }
                        }
                    }
                }
            }
            if (matchedFingerprints.length === 0) {
                throw new PackageInspectionError(
                    "RPM_PACKAGE_SIGNATURE_UNTRUSTED",
                    "RPM 包体签名密钥未能匹配项目活跃的 rpm_package 指纹",
                );
            }
        } finally {
            await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
        }
    }

    const packageVersion =
        epochNum && epochNum !== "0"
            ? `${epochNum}:${version}-${releaseTag}`
            : `${version}-${releaseTag}`;

    return {
        format: "rpm",
        packageName,
        packageVersion,
        epoch: epochNum && epochNum !== "0"
            ? epochNum
            : null,
        releaseTag,
        repoArch: input.expectedRepoArch,
        packageArch: rpmArch,
        controlMetadata: {
            name: packageName,
            version,
            release: releaseTag,
            epoch: epochNum,
            arch: rpmArch,
            uncompressedSize: declaredUncompressed,
        },
        rpmSigFingerprints: matchedFingerprints,
        fileCount: fileLines.length,
        uncompressedBytes: declaredUncompressed,
    };
}
