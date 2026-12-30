import { type MirrorCredentials, resolveMirrorCredentials } from "@/infrastructure/crypto/secrets";
import type { Database } from "@/infrastructure/db";
import { getDb } from "@/infrastructure/db";
import { jobs, objectMirrorStates, storageMirrors } from "@/infrastructure/db/schema";
import { getConfig } from "@/infrastructure/config";
import { ApiError } from "@/infrastructure/http/errors";
import { getLogger } from "@/infrastructure/http/logger";
import { assertPublicHostname } from "@/infrastructure/http/ssrf";
import { getMetrics } from "@/infrastructure/metrics";
import { readObjectStream } from "@/infrastructure/storage/s3";
import { requireOrganizationRole } from "@/modules/access/service";

import { createJob, lockJobQueue } from "@/modules/jobs/service";
import { Client as FtpClient } from "basic-ftp";
import { and, asc, eq, isNull, lt, lte, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import { Readable, Writable } from "node:stream";
import { finished } from "node:stream/promises";

export type MirrorRow = typeof storageMirrors.$inferSelect;

function normalizeMirrorErrorCode(error: unknown, fallback = "MIRROR_SYNC_FAILED"): string {
    return error instanceof Error && /^MIRROR_[A-Z0-9_]+$/.test(error.message)
        ? error.message.slice(0, 64)
        : fallback;
}

export async function enqueueMirrorSync(
    db: Pick<Database, "transaction">,
    input: {
        organizationId: string;
        projectId: string;
        objectKey: string;
        objectSize: number;
        objectSha256: string;
        createdBy?: string | null;
    },
): Promise<void> {
    return db.transaction(async (executor) => {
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
        await lockJobQueue(executor, input.projectId);
        const states = await executor
            .insert(objectMirrorStates)
            .values(
                mirrors.map((mirror) => ({
                    objectKey: input.objectKey,
                    mirrorId: mirror.id,
                    organizationId: input.organizationId,
                    projectId: input.projectId,
                    objectSize: input.objectSize,
                    objectSha256: input.objectSha256,
                })),
            )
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
    });
}

export async function listMirrorStates(input: { projectId: string; objectKey: string }) {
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
    jobId: string;
    generation: number;
    signal?: AbortSignal;
}): Promise<void> {
    const signal = input.signal ?? AbortSignal.timeout(getConfig().mirror.timeout * 1000);
    signal.throwIfAborted();
    const db = getDb();
    const owned = and(
        eq(objectMirrorStates.objectKey, input.objectKey),
        eq(objectMirrorStates.mirrorId, input.mirrorId),
        eq(objectMirrorStates.jobId, input.jobId),
        eq(objectMirrorStates.generation, input.generation),
        sql`exists (select 1 from ${jobs} j where j.id = ${input.jobId}
            and j.execution_generation = ${input.generation} and j.state = 'running'
            and j.lease_expires_at > now() and j.cancel_requested_at is null)`,
    );
    const [row] = await db
        .select({
            state: objectMirrorStates,
            mirror: storageMirrors,
            approver: sql<
                string | null
            >`coalesce(${jobs.payload}->>'approvedBy', ${jobs.createdBy})`,
        })
        .from(objectMirrorStates)
        .innerJoin(storageMirrors, eq(objectMirrorStates.mirrorId, storageMirrors.id))
        .innerJoin(jobs, eq(objectMirrorStates.jobId, jobs.id))
        .where(owned)
        .limit(1);
    if (!row) {
        throw new Error("MIRROR_STATE_NOT_FOUND");
    }
    if (!row.mirror.enabled || row.mirror.projectId !== row.state.projectId) {
        throw new Error("MIRROR_DISABLED");
    }
    if (row.state.state === "ready" && row.state.verifiedAt) {
        return;
    }
    const checkApproval = async () => {
        if (!row.approver) {
            return;
        }
        try {
            await requireOrganizationRole(row.approver, row.state.organizationId, "editor", db);
        } catch (error) {
            if (error instanceof ApiError && [403, 404].includes(error.status)) {
                throw new Error("MIRROR_APPROVAL_REVOKED");
            }
            throw error;
        }
    };
    await checkApproval();
    const [claim] = await db
        .update(objectMirrorStates)
        .set({
            state: "syncing",
            attempts: sql`${objectMirrorStates.attempts}
            + 1`,
            errorCode: null,
            nextRetryAt: null,
        })
        .where(
            and(
                owned,
                eq(objectMirrorStates.state, "pending"),
                sql`exists (select 1 from ${storageMirrors} where ${storageMirrors.id} = ${input.mirrorId}
                    and ${storageMirrors.enabled} and ${storageMirrors.publicBaseUrl} = ${row.mirror.publicBaseUrl}
                    and ${storageMirrors.endpoint} is not distinct from ${row.mirror.endpoint})`,
            ),
        )
        .returning({ attempts: objectMirrorStates.attempts });
    if (!claim) {
        throw new Error("MIRROR_SYNC_SUPERSEDED");
    }

    const startedAt = Date.now();
    const metrics = getMetrics();
    try {
        if (row.mirror.kind === "http") {
            await verifyHttpMirror(row.mirror, row.state, signal);
        } else {
            await syncFtpMirror(row.mirror, row.state, signal, async () => {
                await checkApproval();
                const [current] = await db
                    .select({ id: objectMirrorStates.jobId })
                    .from(objectMirrorStates)
                    .where(owned)
                    .limit(1);
                if (!current) {
                    throw new Error("MIRROR_SYNC_SUPERSEDED");
                }
                signal.throwIfAborted();
            });
        }
        await checkApproval();
        signal.throwIfAborted();
        const [saved] = await db
            .update(objectMirrorStates)
            .set({
                state: "ready",
                verifiedAt: new Date(),
                errorCode: null,
                nextRetryAt: null,
                remotePath: input.objectKey,
                remoteSize: row.state.objectSize,
                remoteSha256:
                    row.mirror.kind === "http"
                    || row.state.objectKey.startsWith("automation/")
                    || row.mirror.required
                        ? row.state.objectSha256
                        : null,
                updatedAt: new Date(),
            })
            .where(and(owned, eq(objectMirrorStates.state, "syncing")))
            .returning({ key: objectMirrorStates.objectKey });
        if (!saved) {
            throw new Error("MIRROR_SYNC_SUPERSEDED");
        }
        metrics.mirrorSyncDurationSeconds.observe((Date.now() - startedAt) / 1000, {
            mirror_kind: row.mirror.kind,
            outcome: "ready",
        });
        metrics.mirrorSyncTotal.inc({ mirror_kind: row.mirror.kind, outcome: "ready" });
    } catch (error) {
        metrics.mirrorSyncDurationSeconds.observe((Date.now() - startedAt) / 1000, {
            mirror_kind: row.mirror.kind,
            outcome: "failed",
        });
        metrics.mirrorSyncTotal.inc({ mirror_kind: row.mirror.kind, outcome: "failed" });
        throw error;
    }
}

export async function retryDueMirrorStates(limit = 20): Promise<number> {
    const db = getDb();
    const maxRetries = getConfig().mirror.maxRetries;
    const due = await db
        .select({ state: objectMirrorStates })
        .from(objectMirrorStates)
        .innerJoin(storageMirrors, eq(objectMirrorStates.mirrorId, storageMirrors.id))
        .where(
            and(
                eq(objectMirrorStates.state, "failed"),
                isNull(objectMirrorStates.jobId),
                lte(objectMirrorStates.nextRetryAt, new Date()),
                lt(objectMirrorStates.attempts, maxRetries),
                eq(storageMirrors.enabled, true),
            ),
        )
        .orderBy(asc(objectMirrorStates.nextRetryAt))
        .limit(limit);

    let retried = 0;
    for (const { state } of due) {
        await db
            .transaction(async (tx) => {
                await lockJobQueue(tx, state.projectId);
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
                            isNull(objectMirrorStates.jobId),
                            lte(objectMirrorStates.nextRetryAt, new Date()),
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
            })
            .catch(async (error) => {
                if (!(error instanceof ApiError && error.status === 429)) {
                    throw error;
                }
                await db
                    .update(objectMirrorStates)
                    .set({ nextRetryAt: new Date(Date.now() + 60000) })
                    .where(
                        and(
                            eq(objectMirrorStates.objectKey, state.objectKey),
                            eq(objectMirrorStates.mirrorId, state.mirrorId),
                            eq(objectMirrorStates.state, "failed"),
                            isNull(objectMirrorStates.jobId),
                            lte(objectMirrorStates.nextRetryAt, new Date()),
                        ),
                    );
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
                    jobId: null,
                    generation: null,
                    attempts: 0,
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
    signal?: AbortSignal,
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
        signal: signal
            ? AbortSignal.any([signal, AbortSignal.timeout(300_000)])
            : AbortSignal.timeout(300_000),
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
    signal: AbortSignal,
    beforeRename: () => Promise<void>,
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
    const shouldVerifyReadback =
        state.objectKey.startsWith("automation/")
        || mirror.required
        || (getConfig().mirror.verifyReadback
            && state.objectSize <= getConfig().mirror.maxReadbackSize);
    async function* source() {
        const body = await readObjectStream({ key: state.objectKey, abortSignal: signal });
        const hash = createHash("sha256");
        let bytes = 0;
        for await (const chunk of Readable.fromWeb(body as never)) {
            bytes += chunk.length;
            if (bytes > state.objectSize) {
                throw new Error("MIRROR_SIZE_MISMATCH");
            }
            hash.update(chunk);
            yield chunk;
        }
        if (bytes !== state.objectSize || hash.digest("hex") !== state.objectSha256) {
            throw new Error("MIRROR_HASH_MISMATCH");
        }
    }
    const stream = Readable.from(source(), { objectMode: false });
    const transfer: Transfer = {
        url,
        credentials,
        stream,
        tempPath,
        remotePath,
        expectedSize: state.objectSize,
        expectedSha256: state.objectSha256,
        verifyReadback: shouldVerifyReadback,
        retry: state.attempts > 0,
        signal,
        beforeRename,
    };
    try {
        signal.throwIfAborted();
        if (url.protocol === "sftp:") {
            await sftpAtomicUpload(transfer);
        } else if (url.protocol === "ftps:") {
            await ftpAtomicUpload(transfer);
        } else {
            throw new Error("MIRROR_PROTOCOL_UNSUPPORTED");
        }
    } finally {
        stream.destroy();
    }
}

type Transfer = {
    url: URL;
    credentials: MirrorCredentials;
    stream: Readable;
    tempPath: string;
    remotePath: string;
    expectedSize: number;
    expectedSha256: string;
    verifyReadback: boolean;
    retry: boolean;
    signal: AbortSignal;
    beforeRename: () => Promise<void>;
};

async function matchesRemote(input: Transfer, read: (sink: Writable) => Promise<unknown>) {
    const hash = createHash("sha256");
    let bytes = 0;
    const sink = new Writable({
        write(chunk: Buffer, _, next) {
            bytes += chunk.length;
            if (bytes > input.expectedSize) {
                return next(new Error("MIRROR_SIZE_MISMATCH"));
            }
            hash.update(chunk);
            next();
        },
    });
    try {
        input.signal.throwIfAborted();
        await read(sink);
        await finished(sink, { signal: input.signal, cleanup: true });
        return bytes === input.expectedSize && hash.digest("hex") === input.expectedSha256;
    } finally {
        sink.destroy();
    }
}

async function ftpAtomicUpload(input: Transfer): Promise<void> {
    const client = new FtpClient(30_000);
    const abort = () => client.close();
    input.signal.addEventListener("abort", abort, { once: true });
    let uploadedTemp = false;
    try {
        await client.access({
            host: input.url.hostname,
            port: Number(input.url.port || 21),
            user: input.credentials.username,
            password: input.credentials.password,
            secure: true,
        });
        if (input.retry) {
            const size = await client.size(input.remotePath).catch((error) => {
                if (error.code === 550) {
                    return null;
                }
                throw error;
            });
            if (
                size === input.expectedSize
                && (await matchesRemote(input, (sink) => client.downloadTo(sink, input.remotePath)))
            ) {
                return;
            }
        }
        await ensureFtpDir(client, input.remotePath);
        input.signal.throwIfAborted();
        uploadedTemp = true;
        await client.uploadFrom(input.stream, input.tempPath);
        const size = await client.size(input.tempPath);
        if (size !== input.expectedSize) {
            throw new Error("MIRROR_SIZE_MISMATCH");
        }
        if (
            input.verifyReadback
            && !(await matchesRemote(input, (sink) => client.downloadTo(sink, input.tempPath)))
        ) {
            throw new Error("MIRROR_HASH_MISMATCH");
        }
        await input.beforeRename();
        await client.rename(input.tempPath, input.remotePath);
        uploadedTemp = false;
    } catch (error) {
        if (uploadedTemp && !input.signal.aborted) {
            await client.remove(input.tempPath).catch(() => undefined);
        }
        throw error;
    } finally {
        input.signal.removeEventListener("abort", abort);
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

async function sftpAtomicUpload(input: Transfer): Promise<void> {
    const { default: SftpClient } = await import("ssh2-sftp-client");
    input.signal.throwIfAborted();
    const client = new SftpClient();
    const abort = () => {
        void client.end().catch(() => undefined);
    };
    input.signal.addEventListener("abort", abort, { once: true });
    let uploadedTemp = false;
    try {
        await client.connect({
            host: input.url.hostname,
            port: Number(input.url.port || 22),
            username: input.credentials.username,
            password: input.credentials.password,
            readyTimeout: 15_000,
        });
        input.signal.throwIfAborted();
        if (
            input.retry
            && (await client.exists(input.remotePath))
            && (await client.stat(input.remotePath)).size === input.expectedSize
            && (await matchesRemote(input, (sink) => client.get(input.remotePath, sink)))
        ) {
            return;
        }
        const dir = input.remotePath.slice(0, input.remotePath.lastIndexOf("/"));
        await client.mkdir(dir, true).catch(() => undefined);
        input.signal.throwIfAborted();
        uploadedTemp = true;
        await client.put(input.stream, input.tempPath);
        const stat = await client.stat(input.tempPath);
        if (stat.size !== input.expectedSize) {
            throw new Error("MIRROR_SIZE_MISMATCH");
        }
        if (
            input.verifyReadback
            && !(await matchesRemote(input, (sink) => client.get(input.tempPath, sink)))
        ) {
            throw new Error("MIRROR_HASH_MISMATCH");
        }
        await input.beforeRename();
        try {
            await client.posixRename(input.tempPath, input.remotePath);
        } catch {
            input.signal.throwIfAborted();
            try {
                await client.rename(input.tempPath, input.remotePath);
            } catch (error) {
                input.signal.throwIfAborted();
                if (!(await client.exists(input.tempPath))) {
                    throw error;
                }
                if (!(await client.exists(input.remotePath))) {
                    throw error;
                }
                await client.delete(input.remotePath, true);
                await client.rename(input.tempPath, input.remotePath);
            }
        }
        uploadedTemp = false;
    } catch (error) {
        if (uploadedTemp && !input.signal.aborted) {
            await client.delete(input.tempPath).catch(() => undefined);
        }
        throw error;
    } finally {
        input.signal.removeEventListener("abort", abort);
        await client.end().catch(() => undefined);
    }
}
