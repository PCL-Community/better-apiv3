import { type MirrorCredentials, resolveMirrorCredentials } from "@/infrastructure/crypto/secrets";
import type { Database } from "@/infrastructure/db";
import { getDb } from "@/infrastructure/db";
import { objectMirrorStates, storageMirrors } from "@/infrastructure/db/schema";
import { getEnv } from "@/infrastructure/env";
import { getLogger } from "@/infrastructure/http/logger";
import { assertPublicHostname } from "@/infrastructure/http/ssrf";
import { getMetrics } from "@/infrastructure/metrics";
import { readObjectStream } from "@/infrastructure/storage/s3";

import { createJob } from "@/modules/jobs/service";
import { Client as FtpClient } from "basic-ftp";
import { and, asc, eq, lt, lte, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

export type MirrorRow = typeof storageMirrors.$inferSelect;

function normalizeMirrorErrorCode(error: unknown, fallback = "MIRROR_SYNC_FAILED"): string {
    return error instanceof Error && /^MIRROR_[A-Z0-9_]+$/.test(error.message)
        ? error.message.slice(0, 64)
        : fallback;
}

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
        .select({ id: storageMirrors.id })
        .from(storageMirrors)
        .where(
            and(
                eq(storageMirrors.projectId, input.projectId),
                eq(storageMirrors.enabled, true),
            ),
        );
    if (mirrors.length === 0) {
        return;
    }
    const states = await executor
        .insert(objectMirrorStates)
        .values(mirrors.map((mirror) => (
            {
                objectKey: input.objectKey,
                mirrorId: mirror.id,
                organizationId: input.organizationId,
                projectId: input.projectId,
                objectSize: input.objectSize,
                objectSha256: input.objectSha256,
            }
        )))
        .onConflictDoNothing()
        .returning({ mirrorId: objectMirrorStates.mirrorId });
    for (const { mirrorId } of states) {
        await createJob(executor, {
            organizationId: input.organizationId,
            projectId: input.projectId,
            kind: "mirror_object",
            payload: {
                objectKey: input.objectKey,
                mirrorId,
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
        throw new Error("MIRROR_STATE_NOT_FOUND");
    }
    if (!row.mirror.enabled || row.mirror.projectId !== row.state.projectId) {
        await db.update(objectMirrorStates).set({
            state: "cancelled", errorCode: "MIRROR_DISABLED", nextRetryAt: null, verifiedAt: null,
        }).where(and(
            eq(objectMirrorStates.objectKey, input.objectKey),
            eq(objectMirrorStates.mirrorId, input.mirrorId),
            sql`not exists (select 1 from ${storageMirrors} where ${storageMirrors.id} = ${input.mirrorId}
                and ${storageMirrors.enabled} and ${storageMirrors.projectId} = ${row.state.projectId})`,
        ));
        return;
    }
    const syncStarted = new Date();
    const [claim] = await db
        .update(objectMirrorStates)
        .set({
            state: "syncing",
            attempts: sql`${objectMirrorStates.attempts}
            + 1`,
            errorCode: null,
            updatedAt: syncStarted,
        })
        .where(
            and(
                eq(objectMirrorStates.objectKey, input.objectKey),
                eq(objectMirrorStates.mirrorId, input.mirrorId),
                sql`${objectMirrorStates.state} in ('pending', 'failed')`,
                sql`exists (select 1 from ${storageMirrors} where ${storageMirrors.id} = ${input.mirrorId}
                    and ${storageMirrors.enabled} and ${storageMirrors.publicBaseUrl} = ${row.mirror.publicBaseUrl}
                    and ${storageMirrors.endpoint} is not distinct from ${row.mirror.endpoint})`,
            ),
        ).returning({ attempts: objectMirrorStates.attempts });
    if (!claim) {return;}

    const startedAt = Date.now();
    const metrics = getMetrics();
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
                remoteSha256: row.mirror.kind === "http" || row.state.objectKey.startsWith(
                    "automation/") ||
                              row.mirror.required
                    ? row.state.objectSha256
                    : null,
                updatedAt: new Date(),
            })
            .where(
                and(
                    eq(objectMirrorStates.objectKey, input.objectKey),
                    eq(objectMirrorStates.mirrorId, input.mirrorId),
                    eq(objectMirrorStates.updatedAt, syncStarted),
                    eq(objectMirrorStates.state, "syncing"),
                ),
            );
        metrics.mirrorSyncDurationSeconds.observe(
            (
                Date.now() - startedAt
            ) / 1000,
            {
                mirror_kind: row.mirror.kind,
                outcome: "ready",
            },
        );
        metrics.mirrorSyncTotal.inc({ mirror_kind: row.mirror.kind, outcome: "ready" });
    } catch (error) {
        const attempts = claim.attempts;
        const delay = Math.min(30_000 * 2 ** Math.max(0, attempts - 1), 30 * 60_000);
        await db
            .update(objectMirrorStates)
            .set({
                state: "failed",
                errorCode: normalizeMirrorErrorCode(error),
                nextRetryAt: attempts < getEnv().MIRROR_MAX_RETRIES
                    ? new Date(Date.now() + delay)
                    : null,
                updatedAt: new Date(),
            })
            .where(
                and(
                    eq(objectMirrorStates.objectKey, input.objectKey),
                    eq(objectMirrorStates.mirrorId, input.mirrorId),
                    eq(objectMirrorStates.updatedAt, syncStarted),
                    eq(objectMirrorStates.state, "syncing"),
                ),
            );
        metrics.mirrorSyncDurationSeconds.observe(
            (
                Date.now() - startedAt
            ) / 1000,
            {
                mirror_kind: row.mirror.kind,
                outcome: "failed",
            },
        );
        metrics.mirrorSyncTotal.inc({ mirror_kind: row.mirror.kind, outcome: "failed" });
        throw error;
    }
}

export async function retryDueMirrorStates(limit = 20): Promise<number> {
    const db = getDb();
    const maxRetries = getEnv().MIRROR_MAX_RETRIES;
    const due = await db
        .select({ state: objectMirrorStates })
        .from(objectMirrorStates)
        .innerJoin(storageMirrors, eq(objectMirrorStates.mirrorId, storageMirrors.id))
        .where(
            and(
                eq(objectMirrorStates.state, "failed"),
                lte(objectMirrorStates.nextRetryAt, new Date()),
                lt(objectMirrorStates.attempts, maxRetries),
                eq(storageMirrors.enabled, true),
            ),
        )
        .orderBy(asc(objectMirrorStates.nextRetryAt))
        .limit(limit);

    let retried = 0;
    for (const { state } of due) {
        await db.transaction(async (tx) => {
            const [updated] = await tx
                .update(objectMirrorStates)
                .set({
                    state: "pending",
                    nextRetryAt: null,
                    updatedAt: new Date(),
                })
                .where(
                    and(
                        eq(objectMirrorStates.objectKey, state.objectKey),
                        eq(objectMirrorStates.mirrorId, state.mirrorId),
                        eq(objectMirrorStates.state, "failed"),
                    ),
                )
                .returning({ objectKey: objectMirrorStates.objectKey });
            if (!updated) {
                return;
            }
            await createJob(tx, {
                organizationId: state.organizationId,
                projectId: state.projectId,
                kind: "mirror_object",
                payload: {
                    objectKey: state.objectKey,
                    mirrorId: state.mirrorId,
                    objectSize: state.objectSize,
                    objectSha256: state.objectSha256,
                },
            });
            retried += 1;
        });
    }
    return retried;
}

export async function sampleVerifyMirrorStates(limit = 10): Promise<number> {
    const db = getDb();
    const staleCutoff = new Date(Date.now() - 6 * 60 * 60 * 1000);
    const rows = await db
        .select({ state: objectMirrorStates, mirror: storageMirrors })
        .from(objectMirrorStates)
        .innerJoin(storageMirrors, eq(objectMirrorStates.mirrorId, storageMirrors.id))
        .where(
            and(
                eq(objectMirrorStates.state, "ready"),
                eq(storageMirrors.enabled, true),
                eq(storageMirrors.kind, "http"),
                lte(objectMirrorStates.verifiedAt, staleCutoff),
            ),
        )
        .orderBy(asc(objectMirrorStates.verifiedAt))
        .limit(limit);

    let verified = 0;
    for (const row of rows) {
        try {
            await verifyHttpMirror(row.mirror, row.state);
            await db
                .update(objectMirrorStates)
                .set({ verifiedAt: new Date(), updatedAt: new Date() })
                .where(
                    and(
                        eq(objectMirrorStates.objectKey, row.state.objectKey),
                        eq(objectMirrorStates.mirrorId, row.state.mirrorId),
                        eq(objectMirrorStates.state, "ready"),
                        eq(objectMirrorStates.verifiedAt, row.state.verifiedAt!),
                    ),
                );
            verified += 1;
        } catch (error) {
            getLogger().warn(
                { err: error, mirrorId: row.mirror.id, objectKey: row.state.objectKey },
                "mirror sample verification failed",
            );
            await db
                .update(objectMirrorStates)
                .set({
                    state: "failed",
                    errorCode: normalizeMirrorErrorCode(error, "MIRROR_SAMPLE_VERIFY_FAILED"),
                    nextRetryAt: new Date(Date.now() + 60_000),
                    updatedAt: new Date(),
                })
                .where(
                    and(
                        eq(objectMirrorStates.objectKey, row.state.objectKey),
                        eq(objectMirrorStates.mirrorId, row.state.mirrorId),
                        eq(objectMirrorStates.state, "ready"),
                        eq(objectMirrorStates.verifiedAt, row.state.verifiedAt!),
                    ),
                );
        }
    }
    return verified;
}

async function verifyHttpMirror(
    mirror: MirrorRow,
    state: typeof objectMirrorStates.$inferSelect,
): Promise<void> {
    const url = new URL(`${mirror.publicBaseUrl.replace(/\/+$/, "")}/${state.objectKey}`);
    if (url.protocol !== "https:") {
        throw new Error("MIRROR_URL_NOT_HTTPS");
    }
    await assertPublicHostname(url.hostname);
    const response = await fetch(url, {
        method: "GET",
        headers: { "accept-encoding": "identity" },
        redirect: "error",
        signal: AbortSignal.timeout(300_000),
    });
    if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`MIRROR_HTTP_STATUS_${response.status}`);
    }
    if (!response.body) {
        throw new Error("MIRROR_HTTP_BODY_MISSING");
    }
    let bytes = 0;
    const hash = createHash("sha256");
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        bytes += chunk.byteLength;
        if (bytes > state.objectSize) {
            throw new Error("MIRROR_HTTP_SIZE_MISMATCH");
        }
        hash.update(chunk);
    }
    if (bytes !== state.objectSize || hash.digest("hex") !== state.objectSha256) {
        throw new Error("MIRROR_HTTP_HASH_MISMATCH");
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
    await assertPublicHostname(url.hostname);
    const credentials = resolveMirrorCredentials({
        endpoint: mirror.endpoint,
        credentialsEncrypted: mirror.endpointCredentialsEncrypted,
    });
    const remotePath = `${url.pathname.replace(/\/+$/, "")}/${state.objectKey}`.replace(
        /\/+/g,
        "/",
    );
    const tempPath = `${remotePath}.tmp-${crypto.randomUUID()}`;
    const shouldVerifyReadback = state.objectKey.startsWith("automation/") || mirror.required || (
        getEnv().MIRROR_VERIFY_READBACK &&
        state.objectSize <= getEnv().MIRROR_READBACK_MAX_BYTES
    );
    const tempDir = await mkdtemp(join(tmpdir(), "better-apiv3-mirror-"));
    const localPath = join(tempDir, "object");
    try {
        const source = await readObjectStream({ key: state.objectKey });
        const stream = Readable.fromWeb(source as never);
        if (url.protocol === "sftp:") {
            await sftpAtomicUpload({
                url,
                credentials,
                stream,
                tempPath,
                remotePath,
                expectedSize: state.objectSize,
                expectedSha256: state.objectSha256,
                localReadbackPath: shouldVerifyReadback
                    ? localPath
                    : null,
            });
        } else if (url.protocol === "ftps:") {
            await ftpAtomicUpload({
                url,
                credentials,
                stream,
                tempPath,
                remotePath,
                expectedSize: state.objectSize,
                expectedSha256: state.objectSha256,
                localReadbackPath: shouldVerifyReadback
                    ? localPath
                    : null,
            });
        } else {
            throw new Error("MIRROR_PROTOCOL_UNSUPPORTED");
        }
    } finally {
        await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    }
}

async function ftpAtomicUpload(input: {
    url: URL;
    credentials: MirrorCredentials;
    stream: Readable;
    tempPath: string;
    remotePath: string;
    expectedSize: number;
    expectedSha256: string;
    localReadbackPath: string | null;
}): Promise<void> {
    const client = new FtpClient(30_000);
    let uploadedTemp = false;
    try {
        await client.access({
            host: input.url.hostname,
            port: Number(input.url.port || 21),
            user: input.credentials.username,
            password: input.credentials.password,
            secure: true,
        });
        await ensureFtpDir(client, input.remotePath);
        await client.uploadFrom(input.stream, input.tempPath);
        uploadedTemp = true;
        const size = await client.size(input.tempPath);
        if (size !== input.expectedSize) {
            throw new Error("MIRROR_SIZE_MISMATCH");
        }
        if (input.localReadbackPath) {
            const writeStream = createWriteStream(input.localReadbackPath);
            try {
                await client.downloadTo(writeStream, input.tempPath);
            } finally {
                if (!writeStream.closed) {
                    writeStream.destroy();
                }
            }
            const actual = await hashFile(input.localReadbackPath);
            if (actual !== input.expectedSha256) {
                throw new Error("MIRROR_HASH_MISMATCH");
            }
        }
        await client.rename(input.tempPath, input.remotePath);
        uploadedTemp = false;
    } catch (error) {
        if (uploadedTemp) {
            await client.remove(input.tempPath).catch(() => undefined);
        }
        throw error;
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

async function sftpAtomicUpload(input: {
    url: URL;
    credentials: MirrorCredentials;
    stream: Readable;
    tempPath: string;
    remotePath: string;
    expectedSize: number;
    expectedSha256: string;
    localReadbackPath: string | null;
}): Promise<void> {
    const { default: SftpClient } = await import("ssh2-sftp-client");
    const client = new SftpClient();
    let uploadedTemp = false;
    try {
        await client.connect({
            host: input.url.hostname,
            port: Number(input.url.port || 22),
            username: input.credentials.username,
            password: input.credentials.password,
            readyTimeout: 15_000,
        });
        const dir = input.remotePath.slice(0, input.remotePath.lastIndexOf("/"));
        await client.mkdir(dir, true).catch(() => undefined);
        await client.put(input.stream, input.tempPath);
        uploadedTemp = true;
        const stat = await client.stat(input.tempPath);
        if (stat.size !== input.expectedSize) {
            throw new Error("MIRROR_SIZE_MISMATCH");
        }
        if (input.localReadbackPath) {
            await client.get(input.tempPath, input.localReadbackPath);
            const actual = await hashFile(input.localReadbackPath);
            if (actual !== input.expectedSha256) {
                throw new Error("MIRROR_HASH_MISMATCH");
            }
        }
        try {
            await client.posixRename(input.tempPath, input.remotePath);
        } catch {
            try {
                await client.rename(input.tempPath, input.remotePath);
            } catch {
                await client.delete(input.remotePath, true).catch(() => undefined);
                await client.rename(input.tempPath, input.remotePath);
            }
        }
        uploadedTemp = false;
    } catch (error) {
        if (uploadedTemp) {
            await client.delete(input.tempPath).catch(() => undefined);
        }
        throw error;
    } finally {
        await client.end().catch(() => undefined);
    }
}

async function hashFile(path: string): Promise<string> {
    const hash = createHash("sha256");
    await pipeline(createReadStream(path), hash);
    return hash.digest("hex");
}
