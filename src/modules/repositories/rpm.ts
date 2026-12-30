import { getConfig } from "@/infrastructure/config";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
    copyFile,
    link,
    lstat,
    mkdir,
    mkdtemp,
    readdir,
    readFile,
    rm,
    statfs,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import type { BuiltRepoFile } from "./apt";

const execFileAsync = promisify(execFile);

function sha256Hex(buf: Buffer): string {
    return createHash("sha256").update(buf).digest("hex");
}

function sha512Hex(buf: Buffer): string {
    return createHash("sha512").update(buf).digest("hex");
}

function contentTypeForRepodataFile(fileName: string): string {
    if (fileName.endsWith(".xml")) {
        return "application/xml; charset=utf-8";
    }
    if (fileName.endsWith(".gz")) {
        return "application/gzip";
    }
    if (fileName.endsWith(".xz")) {
        return "application/x-xz";
    }
    if (fileName.endsWith(".zst")) {
        return "application/zstd";
    }
    return "application/octet-stream";
}

export function parseRepomdLocationHrefs(repomdXml: string): string[] {
    const hrefs: string[] = [];
    const regex = /<location\s+[^>]*href="([^"]+)"/g;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(repomdXml)) !== null) {
        const href = match[1]!;
        if (!href.startsWith("repodata/") || href.includes("..") || href.includes("\\")) {
            throw new Error(`Unexpected repodata location href in repomd.xml: ${href}`);
        }
        hrefs.push(href);
    }
    return hrefs;
}

export async function buildRpmSnapshotMetadata(input: {
    repoArch: "x86_64" | "aarch64";
    packages: Array<{
        fileName: string;
        localFilePath: string;
    }>;
}): Promise<{
    repomdBytes: Buffer;
    repomdSha256: string;
    repomdLogicalPath: string;
    files: BuiltRepoFile[];
}> {
    const workDir = await mkdtemp(join(tmpdir(), "apiv3-rpmrepo-"));
    try {
        const packagesDir = join(workDir, "Packages");
        await mkdir(packagesDir, { recursive: true });

        const sortedPackages = input.packages
            .slice()
            .sort((a, b) => a.fileName.localeCompare(b.fileName));
        for (const pkg of sortedPackages) {
            const dest = join(packagesDir, pkg.fileName);
            try {
                await link(pkg.localFilePath, dest);
            } catch (error) {
                if (
                    !["EPERM", "EXDEV", "ENOTSUP"].includes(
                        (error as NodeJS.ErrnoException).code ?? "",
                    )
                ) {
                    throw error;
                }
                const disk = await statfs(packagesDir);
                const source = await lstat(pkg.localFilePath);
                if (source.size + getConfig().upload.reservedDiskSpace > disk.bavail * disk.bsize) {
                    throw new Error("Insufficient free space for RPM snapshot");
                }
                await copyFile(pkg.localFilePath, dest);
            }
        }

        const createrepoBin = getConfig().tools.createrepoC;
        await execFileAsync(
            createrepoBin,
            [
                "--unique-md-filenames",
                "--checksum",
                "sha256",
                "--general-compress-type",
                "gz",
                "--no-database",
                workDir,
            ],
            {
                timeout: 120_000,
                maxBuffer: 16 * 1024 * 1024,
                env: { ...process.env, LC_ALL: "C", LANG: "C" },
            },
        );

        const repodataDir = join(workDir, "repodata");
        let remainingBytes = 128 * 1024 * 1024;
        const readMetadata = async (name: string) => {
            const path = join(repodataDir, name);
            const info = await lstat(path);
            if (!info.isFile() || info.size > remainingBytes) {
                throw new Error("Invalid or oversized RPM snapshot metadata");
            }
            remainingBytes -= info.size;
            return readFile(path);
        };
        const repomdBytes = await readMetadata("repomd.xml");
        const repomdText = repomdBytes.toString("utf8");
        const hrefs = parseRepomdLocationHrefs(repomdText);

        const files: BuiltRepoFile[] = [];
        const entries = await readdir(repodataDir);
        if (entries.length > 1024) {
            throw new Error("Too many RPM metadata files");
        }
        const entrySet = new Set(entries);
        for (const href of hrefs) {
            const rel = href.slice("repodata/".length);
            if (!entrySet.has(rel)) {
                throw new Error(`repomd.xml references missing repodata file: ${href}`);
            }
        }

        for (const name of entries.sort()) {
            if (name === "repomd.xml") {
                continue;
            }
            const content = await readMetadata(name);
            files.push({
                logicalPath: `repodata/${name}`,
                content,
                sha256: sha256Hex(content),
                sha512: sha512Hex(content),
                size: content.length,
                contentType: contentTypeForRepodataFile(name),
                isImmutable: true,
            });
        }

        const repomdLogicalPath = "repodata/repomd.xml";
        const repomdSha256 = sha256Hex(repomdBytes);
        files.push({
            logicalPath: repomdLogicalPath,
            content: repomdBytes,
            sha256: repomdSha256,
            sha512: sha512Hex(repomdBytes),
            size: repomdBytes.length,
            contentType: "application/xml; charset=utf-8",
            isImmutable: false,
        });

        return {
            repomdBytes,
            repomdSha256,
            repomdLogicalPath,
            files,
        };
    } finally {
        await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
}
