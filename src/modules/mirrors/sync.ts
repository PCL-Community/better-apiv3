import type { Database } from "@/infrastructure/db";
import { getDb } from "@/infrastructure/db";
import { objectMirrorStates, storageMirrors } from "@/infrastructure/db/schema";
import { getEnv } from "@/infrastructure/env";
import { readObjectStream } from "@/infrastructure/storage/s3";

import { createJob } from "@/modules/jobs/service";
import { Client as FtpClient } from "basic-ftp";
import { and, eq, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import SftpClient from "ssh2-sftp-client";

export type MirrorRow = typeof storageMirrors.$inferSelect;

export async function enqueueMirrorSync(
    executor: Pick<Database, "insert" | "select">,
    input: {
        organizationId: string;
        projectId: string;
        objectKey: string;
        objectSize: number;
        objectSha256: string;
        createdBy?: string | null;
    },
): Promise<void> {
    const mirrors = await executor
        .select()
        .from(storageMirrors)
        .where(
            and(
                eq(storageMirrors.projectId, input.projectId),
                eq(storageMirrors.enabled, true),
            ),
        );
    for (const mirror of mirrors) {
        const [state] = await executor
            .insert(objectMirrorStates)
            .values({
                objectKey: input.objectKey,
                mirrorId: mirror.id,
                organizationId: input.organizationId,
                projectId: input.projectId,
                objectSize: input.objectSize,
                objectSha256: input.objectSha256,
            })
            .onConflictDoNothing()
            .returning();
        if (!state) {
            continue;
        }
        await createJob(executor, {
            organizationId: input.organizationId,
            projectId: input.projectId,
            kind: "mirror_object",
            payload: {
                objectKey: input.objectKey,
                mirrorId: mirror.id,
                objectSize: input.objectSize,
                objectSha256: input.objectSha256,
            },
            createdBy: input.createdBy ?? null,
        });
    }
}

export async function listMirrorStates(input: {
    projectId: string;
    objectKey: string;
}) {
    return getDb()
        .select({
            state: objectMirrorStates,
            mirror: storageMirrors,
        })
        .from(objectMirrorStates)
        .innerJoin(storageMirrors, eq(objectMirrorStates.mirrorId, storageMirrors.id))
        .where(
            and(
                eq(objectMirrorStates.projectId, input.projectId),
                eq(objectMirrorStates.objectKey, input.objectKey),
            ),
        )
        .orderBy(storageMirrors.priority, storageMirrors.createdAt);
}

export async function syncObjectToMirror(input: {
    objectKey: string;
    mirrorId: string;
}): Promise<void> {
    const db = getDb();
    const [row] = await db
        .select({ state: objectMirrorStates, mirror: storageMirrors })
        .from(objectMirrorStates)
        .innerJoin(storageMirrors, eq(objectMirrorStates.mirrorId, storageMirrors.id))
        .where(
            and(
                eq(objectMirrorStates.objectKey, input.objectKey),
                eq(objectMirrorStates.mirrorId, input.mirrorId),
            ),
        )
        .limit(1);
    if (!row) {
        throw new Error("Mirror state not found");
    }
    await db
        .update(objectMirrorStates)
        .set({
            state: "syncing",
            attempts: sql`${objectMirrorStates.attempts} + 1`,
            errorCode: null,
            updatedAt: new Date(),
        })
        .where(
            and(
                eq(objectMirrorStates.objectKey, input.objectKey),
                eq(objectMirrorStates.mirrorId, input.mirrorId),
            ),
        );

    try {
        if (row.mirror.kind === "http") {
            await verifyHttpMirror(row.mirror, row.state);
        } else {
            await syncFtpMirror(row.mirror, row.state);
        }
        await db
            .update(objectMirrorStates)
            .set({
                state: "ready",
                verifiedAt: new Date(),
                errorCode: null,
                nextRetryAt: null,
                remotePath: input.objectKey,
                remoteSize: row.state.objectSize,
                updatedAt: new Date(),
            })
            .where(
                and(
                    eq(objectMirrorStates.objectKey, input.objectKey),
                    eq(objectMirrorStates.mirrorId, input.mirrorId),
                ),
            );
    } catch (error) {
        const attempts = row.state.attempts + 1;
        const delay = Math.min(30_000 * 2 ** Math.max(0, attempts - 1), 30 * 60_000);
        await db
            .update(objectMirrorStates)
            .set({
                state: "failed",
                errorCode: error instanceof Error
                    ? error.message.slice(0, 200)
                    : "MIRROR_SYNC_FAILED",
                nextRetryAt: new Date(Date.now() + delay),
                updatedAt: new Date(),
            })
            .where(
                and(
                    eq(objectMirrorStates.objectKey, input.objectKey),
                    eq(objectMirrorStates.mirrorId, input.mirrorId),
                ),
            );
        throw error;
    }
}

async function verifyHttpMirror(
    mirror: MirrorRow,
    state: typeof objectMirrorStates.$inferSelect,
): Promise<void> {
    const url = `${mirror.publicBaseUrl.replace(/\/+$/, "")}/${state.objectKey}`;
    const response = await fetch(url, { method: "HEAD" });
    if (!response.ok) {
        throw new Error(`MIRROR_HTTP_STATUS_${response.status}`);
    }
    const length = Number(response.headers.get("content-length") ?? "0");
    if (length > 0 && length !== state.objectSize) {
        throw new Error("MIRROR_HTTP_SIZE_MISMATCH");
    }
}

async function syncFtpMirror(
    mirror: MirrorRow,
    state: typeof objectMirrorStates.$inferSelect,
): Promise<void> {
    if (!mirror.endpoint) {
        throw new Error("MIRROR_ENDPOINT_MISSING");
    }
    const url = new URL(mirror.endpoint);
    const remotePath = `${url.pathname.replace(/\/+$/, "")}/${state.objectKey}`.replace(
        /\/+/g,
        "/",
    );
    const tempPath = `${remotePath}.tmp-${crypto.randomUUID()}`;
    const tempDir = await mkdtemp(join(tmpdir(), "better-apiv3-mirror-"));
    const localPath = join(tempDir, "object");
    try {
        const source = await readObjectStream({ key: state.objectKey });
        const stream = Readable.fromWeb(source as never);
        if (url.protocol === "sftp:") {
            await sftpUpload(url, stream, tempPath, remotePath, state.objectSize);
        } else if (url.protocol === "ftps:") {
            await ftpUpload(url, stream, tempPath, remotePath, state.objectSize);
        } else {
            throw new Error("MIRROR_PROTOCOL_UNSUPPORTED");
        }

        if (getEnv().MIRROR_VERIFY_READBACK && state.objectSize
            <= getEnv().MIRROR_READBACK_MAX_BYTES) {
            if (url.protocol === "sftp:") {
                await sftpDownload(url, localPath, remotePath);
            } else {
                await ftpDownload(url, localPath, remotePath);
            }
            const actual = await hashFile(localPath);
            if (actual !== state.objectSha256) {
                throw new Error("MIRROR_HASH_MISMATCH");
            }
        }
    } finally {
        await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    }
}

async function ftpUpload(
    url: URL,
    stream: Readable,
    tempPath: string,
    remotePath: string,
    expectedSize: number,
): Promise<void> {
    const client = new FtpClient(30_000);
    try {
        await client.access({
            host: url.hostname,
            port: Number(url.port || 21),
            user: decodeURIComponent(url.username),
            password: decodeURIComponent(url.password),
            secure: true,
        });
        await ensureFtpDir(client, remotePath);
        await client.uploadFrom(stream, tempPath);
        const size = await client.size(tempPath);
        if (size !== expectedSize) {
            throw new Error("MIRROR_SIZE_MISMATCH");
        }
        await client.rename(tempPath, remotePath);
    } finally {
        client.close();
    }
}

async function ftpDownload(url: URL, localPath: string, remotePath: string): Promise<void> {
    const client = new FtpClient(30_000);
    try {
        await client.access({
            host: url.hostname,
            port: Number(url.port || 21),
            user: decodeURIComponent(url.username),
            password: decodeURIComponent(url.password),
            secure: true,
        });
        await client.downloadTo(createWriteStream(localPath), remotePath);
    } finally {
        client.close();
    }
}

async function ensureFtpDir(client: FtpClient, remotePath: string): Promise<void> {
    const parts = remotePath.split("/").filter(Boolean);
    parts.pop();
    let current = "";
    for (const part of parts) {
        current += `/${part}`;
        await client.ensureDir(current).catch(() => undefined);
    }
}

async function sftpUpload(
    url: URL,
    stream: Readable,
    tempPath: string,
    remotePath: string,
    expectedSize: number,
): Promise<void> {
    const client = new SftpClient();
    try {
        await client.connect({
            host: url.hostname,
            port: Number(url.port || 22),
            username: decodeURIComponent(url.username),
            password: decodeURIComponent(url.password),
        });
        const dir = remotePath.slice(0, remotePath.lastIndexOf("/"));
        await client.mkdir(dir, true).catch(() => undefined);
        await client.put(stream, tempPath);
        const stat = await client.stat(tempPath);
        if (stat.size !== expectedSize) {
            throw new Error("MIRROR_SIZE_MISMATCH");
        }
        await client.rename(tempPath, remotePath);
    } finally {
        await client.end().catch(() => undefined);
    }
}

async function sftpDownload(url: URL, localPath: string, remotePath: string): Promise<void> {
    const client = new SftpClient();
    try {
        await client.connect({
            host: url.hostname,
            port: Number(url.port || 22),
            username: decodeURIComponent(url.username),
            password: decodeURIComponent(url.password),
        });
        await client.get(remotePath, localPath);
    } finally {
        await client.end().catch(() => undefined);
    }
}

async function hashFile(path: string): Promise<string> {
    const hash = createHash("sha256");
    await pipeline(createReadStream(path), hash);
    return hash.digest("hex");
}
