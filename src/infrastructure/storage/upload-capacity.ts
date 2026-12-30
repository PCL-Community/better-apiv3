import { getConfig } from "@/infrastructure/config";
import { ApiError } from "@/infrastructure/http/errors";
import { getLogger } from "@/infrastructure/http/logger";
import { getMetrics } from "@/infrastructure/metrics";
import { lstat, mkdtemp, opendir, rm, rmdir, statfs } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Reservation = {
    projectId: string;
    planId: string;
    bytes: number;
    remaining: number;
};

const globals = globalThis as typeof globalThis & {
    __betterApiv3Uploads?: Set<Reservation>;
};

const active = (globals.__betterApiv3Uploads ??= new Set<Reservation>());
const prefix = "better-apiv3-upload-";

function updateMetrics() {
    getMetrics().uploadReservedBytes.set([...active].reduce((sum, item) => sum + item.bytes, 0));
    getMetrics().uploadActive.set(active.size);
}

function unavailable() {
    getMetrics().admissionRejectedTotal.inc({ group: "upload", reason: "capacity" });
    return new ApiError(503, "CAPACITY_EXCEEDED", "上传资源暂时不足，请稍后重试", undefined, {
        "retry-after": "2",
    });
}

async function checkDisk() {
    const disk = await statfs(tmpdir());
    const outstanding = [...active].reduce((sum, item) => sum + item.remaining, 0);
    if (disk.bavail * disk.bsize - outstanding < getConfig().upload.reservedDiskSpace) {
        throw unavailable();
    }
}

export async function cleanupStaleUploads() {
    const base = tmpdir();
    for await (const entry of await opendir(base)) {
        if (!entry.isDirectory() || !entry.name.startsWith(prefix)) {
            continue;
        }
        const expiry = /^(\d{13})-[A-Za-z0-9]{6}$/.exec(entry.name.slice(prefix.length));
        if (!expiry || Number(expiry[1]) > Date.now()) {
            continue;
        }
        const dir = join(base, entry.name);
        try {
            const stat = await lstat(dir);
            if (!stat.isDirectory() || (process.getuid && stat.uid !== process.getuid())) {
                continue;
            }
            if (process.getuid && stat.mode & 0o077) {
                continue;
            }
            await rm(join(dir, "part"), { force: true });
            await rmdir(dir);
        } catch (err) {
            if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
                getLogger().warn({ err }, "could not clean expired upload");
            }
        }
    }
}

export type UploadLease = {
    path: string;
    signal: AbortSignal;
    expiresAt: Date;
    received: (bytes: number) => Promise<void>;
    endRead: () => void;
};

export async function withUploadReservation<T>(
    input: { projectId: string; planId: string; bytes: number; signal: AbortSignal },
    consume: (lease: UploadLease) => Promise<T>,
) {
    const settings = getConfig();
    input.signal.throwIfAborted();
    const entries = [...active];
    if (
        entries.filter((item) => item.planId === input.planId).length
            >= settings.upload.maxConcurrentPerPlan
        || entries.filter((item) => item.projectId === input.projectId).length
            >= settings.upload.maxConcurrentPerProject
    ) {
        getMetrics().admissionRejectedTotal.inc({ group: "upload", reason: "quota" });
        throw ApiError.tooManyRequests("项目的并行上传数量已达上限，请稍后重试", 2);
    }
    if (
        active.size >= settings.upload.maxConcurrent
        || entries.reduce((sum, item) => sum + item.bytes, input.bytes)
            > settings.upload.maxTemporaryStorage
    ) {
        throw unavailable();
    }
    const item = { ...input, remaining: input.bytes };
    active.add(item);
    updateMetrics();

    const timeout = new AbortController();
    const signal = AbortSignal.any([input.signal, timeout.signal]);
    const limit = settings.upload.timeout * 1_000;
    const expiresAt = new Date(Date.now() + limit + 60_000);
    const abort = () => timeout.abort(new ApiError(408, "UPLOAD_TIMEOUT", "上传超时，请重试"));
    const deadline = setTimeout(abort, limit).unref();
    const idle = setTimeout(abort, settings.upload.idleTimeout * 1_000).unref();
    let dir: string | undefined;
    let sinceCheck = 0;
    try {
        await checkDisk();
        dir = await mkdtemp(join(tmpdir(), prefix + expiresAt.getTime() + "-"));
        signal.throwIfAborted();
        return await consume({
            path: join(dir, "part"),
            signal,
            expiresAt,
            async received(bytes) {
                signal.throwIfAborted();
                if (bytes > item.remaining) {
                    throw ApiError.conflict("UPLOAD_SIZE_MISMATCH", "收到的文件过大");
                }
                if (bytes > 0) {
                    idle.refresh();
                }
                item.remaining -= bytes;
                sinceCheck += bytes;
                if (sinceCheck >= 64 * 1024 * 1024) {
                    sinceCheck = 0;
                    await checkDisk();
                }
            },
            endRead: () => clearTimeout(idle),
        });
    } catch (error) {
        if (timeout.signal.aborted) {
            throw timeout.signal.reason;
        }
        if ((error as NodeJS.ErrnoException)?.code === "ENOSPC") {
            throw unavailable();
        }
        throw error;
    } finally {
        clearTimeout(deadline);
        clearTimeout(idle);
        if (dir) {
            await rm(dir, { recursive: true, force: true }).catch((err) =>
                getLogger().warn({ err }, "upload directory cleanup deferred"),
            );
        }
        active.delete(item);
        updateMetrics();
    }
}
