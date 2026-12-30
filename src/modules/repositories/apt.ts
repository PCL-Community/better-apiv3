import { getConfig } from "@/infrastructure/config";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { gzip } from "node:zlib";

const MAX_PACKAGES_BYTES = 64 * 1024 * 1024;
const compressGzip = promisify(gzip);

export type AptSnapshotPackage = {
    packageName: string;
    packageVersion: string;
    repoArch: "amd64" | "arm64";
    fileName: string;
    verifiedSha256: string;
    verifiedSha512: string;
    verifiedSize: number;
    controlMetadata: Record<string, unknown> | null;
};

export type BuiltRepoFile = {
    logicalPath: string;
    content: Buffer;
    sha256: string;
    sha512: string;
    size: number;
    contentType: string;
    isImmutable: boolean;
};

export function aptPoolPrefix(packageName: string): string {
    const lower = packageName.toLowerCase();
    if (lower.startsWith("lib") && lower.length >= 4) {
        return lower.slice(0, 4);
    }
    return lower.slice(0, 1) || "_";
}

export function aptPoolRelativePath(
    component: string,
    packageName: string,
    fileName: string,
): string {
    return `pool/${component}/${aptPoolPrefix(packageName)}/${packageName}/${fileName}`;
}

async function deterministicGzip(input: Buffer): Promise<Buffer> {
    const gz = await compressGzip(input, { level: 9 });
    // Zero out MTIME bytes [4..7] and normalize OS flag [9] = Unix (0x03) for reproducibility.
    if (gz.length >= 10) {
        gz[4] = 0;
        gz[5] = 0;
        gz[6] = 0;
        gz[7] = 0;
        gz[9] = 0x03;
    }
    return gz;
}

async function compressXz(input: Buffer): Promise<Buffer> {
    const xzBin = getConfig().tools.xz;
    return new Promise((resolve, reject) => {
        const child = spawn(xzBin, ["-c", "--check=crc32", "-6"], {
            stdio: ["pipe", "pipe", "pipe"],
        });
        const stdoutChunks: Buffer[] = [];
        const stderrChunks: Buffer[] = [];
        const timer = setTimeout(() => {
            child.kill("SIGKILL");
            reject(new Error("xz compression timed out"));
        }, 30_000);

        let outputBytes = 0;
        let errorBytes = 0;
        child.stdout.on("data", (chunk: Buffer) => {
            outputBytes += chunk.length;
            if (outputBytes > MAX_PACKAGES_BYTES * 1.1) {
                child.kill("SIGKILL");
                reject(new Error("xz output exceeds metadata size limit"));
            } else {
                stdoutChunks.push(chunk);
            }
        });
        child.stderr.on("data", (chunk: Buffer) => {
            errorBytes += chunk.length;
            if (errorBytes <= 64 * 1024) {
                stderrChunks.push(chunk);
            }
        });
        child.stdin.on("error", (error) => {
            child.kill("SIGKILL");
            reject(error);
        });
        child.on("error", (err) => {
            clearTimeout(timer);
            reject(err);
        });
        child.on("close", (code) => {
            clearTimeout(timer);
            if (code !== 0) {
                reject(
                    new Error(
                        `xz exited with code ${code}: ${Buffer.concat(stderrChunks).toString(
                            "utf8",
                        )}`,
                    ),
                );
                return;
            }
            resolve(Buffer.concat(stdoutChunks));
        });

        child.stdin.end(input);
    });
}

function sha256Hex(buf: Buffer): string {
    return createHash("sha256").update(buf).digest("hex");
}

function sha512Hex(buf: Buffer): string {
    return createHash("sha512").update(buf).digest("hex");
}

function formatAptStanza(pkg: AptSnapshotPackage, component: string): string {
    const meta = pkg.controlMetadata ?? {};
    const lines: string[] = [];
    const str = (key: string) => {
        const value = meta[key];
        return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
    };

    const arch = str("Architecture") ?? pkg.repoArch;
    lines.push(`Package: ${pkg.packageName}`);
    lines.push(`Version: ${pkg.packageVersion}`);
    lines.push(`Architecture: ${arch}`);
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
        const val = str(key);
        if (val !== null) {
            lines.push(`${key}: ${val}`);
        }
    }
    lines.push(`Filename: ${aptPoolRelativePath(component, pkg.packageName, pkg.fileName)}`);
    lines.push(`Size: ${pkg.verifiedSize}`);
    lines.push(`SHA256: ${pkg.verifiedSha256}`);
    lines.push(`SHA512: ${pkg.verifiedSha512}`);

    const desc =
        typeof meta.Description === "string" && meta.Description.trim().length > 0
            ? meta.Description
            : `${pkg.packageName} package`;
    lines.push(`Description: ${desc}`);

    return lines.join("\n");
}

export async function buildAptSnapshotMetadata(input: {
    origin: string;
    label: string;
    channelSlug: string;
    component: string;
    architectures?: readonly ("amd64" | "arm64")[];
    now: Date;
    validUntil: Date;
    packages: AptSnapshotPackage[];
}): Promise<{
    releaseBytes: Buffer;
    releaseSha256: string;
    releaseLogicalPath: string;
    files: BuiltRepoFile[];
}> {
    const architectures = input.architectures ?? (["amd64", "arm64"] as const);
    const files: BuiltRepoFile[] = [];
    const distEntries: Array<{
        relPath: string;
        size: number;
        sha256: string;
        sha512: string;
    }> = [];

    const addFile = (
        logicalPath: string,
        content: Buffer,
        contentType: string,
        isImmutable: boolean,
    ): BuiltRepoFile => {
        const sha256 = sha256Hex(content);
        const sha512 = sha512Hex(content);
        const file: BuiltRepoFile = {
            logicalPath,
            content,
            sha256,
            sha512,
            size: content.length,
            contentType,
            isImmutable,
        };
        files.push(file);
        return file;
    };

    for (const arch of architectures) {
        const archPackages = input.packages
            .filter((pkg) => pkg.repoArch === arch)
            .slice()
            .sort(
                (a, b) =>
                    a.packageName.localeCompare(b.packageName)
                    || a.packageVersion.localeCompare(b.packageVersion)
                    || a.fileName.localeCompare(b.fileName)
                    || a.verifiedSha256.localeCompare(b.verifiedSha256),
            );
        let size = 0;
        const packagesText =
            archPackages.length > 0
                ? `${archPackages
                      .map((pkg) => {
                          const stanza = formatAptStanza(pkg, input.component);
                          size += Buffer.byteLength(stanza) + 2;
                          if (size > MAX_PACKAGES_BYTES) {
                              throw new Error("APT metadata exceeds size limit");
                          }
                          return stanza;
                      })
                      .join("\n\n")}\n`
                : "";
        const rawBuf = Buffer.from(packagesText, "utf8");
        const gzBuf = await deterministicGzip(rawBuf);
        const xzBuf = await compressXz(rawBuf);

        const binBase = `${input.component}/binary-${arch}`;
        const distPrefix = `dists/${input.channelSlug}/${binBase}`;
        const variants: Array<{
            name: string;
            content: Buffer;
            contentType: string;
        }> = [
            { name: "Packages", content: rawBuf, contentType: "text/plain; charset=utf-8" },
            { name: "Packages.gz", content: gzBuf, contentType: "application/gzip" },
            { name: "Packages.xz", content: xzBuf, contentType: "application/x-xz" },
        ];

        const seenByHash = new Set<string>();
        for (const variant of variants) {
            const built = addFile(
                `${distPrefix}/${variant.name}`,
                variant.content,
                variant.contentType,
                false,
            );
            distEntries.push({
                relPath: `${binBase}/${variant.name}`,
                size: built.size,
                sha256: built.sha256,
                sha512: built.sha512,
            });
            if (!seenByHash.has(built.sha256)) {
                seenByHash.add(built.sha256);
                addFile(
                    `${distPrefix}/by-hash/SHA512/${built.sha512}`,
                    variant.content,
                    variant.contentType,
                    true,
                );
                addFile(
                    `${distPrefix}/by-hash/SHA256/${built.sha256}`,
                    variant.content,
                    variant.contentType,
                    true,
                );
            }
        }
    }

    distEntries.sort((a, b) => a.relPath.localeCompare(b.relPath));

    const maxSizeWidth = Math.max(1, ...distEntries.map((entry) => String(entry.size).length));
    const formatLine = (hash: string, size: number, path: string) =>
        ` ${hash} ${String(size).padStart(maxSizeWidth, " ")} ${path}`;

    const releaseLines = [
        `Origin: ${input.origin}`,
        `Label: ${input.label}`,
        `Suite: ${input.channelSlug}`,
        `Codename: ${input.channelSlug}`,
        `Date: ${input.now.toUTCString()}`,
        `Valid-Until: ${input.validUntil.toUTCString()}`,
        `Architectures: ${architectures.join(" ")}`,
        `Components: ${input.component}`,
        `Acquire-By-Hash: yes`,
        `SHA256:`,
        ...distEntries.map((entry) => formatLine(entry.sha256, entry.size, entry.relPath)),
        `SHA512:`,
        ...distEntries.map((entry) => formatLine(entry.sha512, entry.size, entry.relPath)),
        "",
    ];

    const releaseBytes = Buffer.from(releaseLines.join("\n"), "utf8");
    const releaseLogicalPath = `dists/${input.channelSlug}/Release`;
    const releaseFile = addFile(
        releaseLogicalPath,
        releaseBytes,
        "text/plain; charset=utf-8",
        false,
    );

    return {
        releaseBytes,
        releaseSha256: releaseFile.sha256,
        releaseLogicalPath,
        files,
    };
}
