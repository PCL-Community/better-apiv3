import { getDb } from "@/infrastructure/db";
import { isUniqueViolation } from "@/infrastructure/db/errors";
import { idempotencyRecords } from "@/infrastructure/db/schema";
import { and, eq, lt, or } from "drizzle-orm";
import { createHash } from "node:crypto";

import { ApiError } from "./errors";

const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
const PROCESSING_STALE_MS = 5 * 60 * 1000;

export type IdempotencyReplay = {
    status: number;
    body: Record<string, unknown>;
};

export type IdempotencyHandle = {
    recordId: string;
    replay: IdempotencyReplay | null;
};

function hashBody(body: unknown): string {
    return createHash("sha256")
        .update(JSON.stringify(body ?? null))
        .digest("hex");
}

export async function beginIdempotency(input: {
    organizationId: string;
    actorUserId: string;
    method: string;
    path: string;
    key: string | undefined;
    body: unknown;
    ttlMs?: number;
}): Promise<IdempotencyHandle | null> {
    if (!input.key) {
        return null;
    }
    const key = input.key.trim();
    if (key.length === 0 || key.length > 128) {
        throw ApiError.badRequest(
            "IDEMPOTENCY_KEY_INVALID",
            "Idempotency-Key 长度必须在 1 到 128 个字符之间",
        );
    }
    const requestHash = hashBody(input.body);
    const ttlMs = input.ttlMs ?? DEFAULT_TTL_MS;
    const db = getDb();
    const insertRecord = async () => {
        const [record] = await db
            .insert(idempotencyRecords)
            .values({
                organizationId: input.organizationId,
                actorUserId: input.actorUserId,
                method: input.method,
                path: input.path,
                key,
                requestHash,
                status: "processing",
                expiresAt: new Date(Date.now() + ttlMs),
            })
            .returning();
        if (!record) {
            throw new Error("Failed to create idempotency record");
        }
        return { recordId: record.id, replay: null } satisfies IdempotencyHandle;
    };

    for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
            return await insertRecord();
        } catch (error) {
            if (!isUniqueViolation(error)) {
                throw error;
            }
            const [record] = await db
                .select()
                .from(idempotencyRecords)
                .where(
                    and(
                        eq(idempotencyRecords.organizationId, input.organizationId),
                        eq(idempotencyRecords.actorUserId, input.actorUserId),
                        eq(idempotencyRecords.method, input.method),
                        eq(idempotencyRecords.path, input.path),
                        eq(idempotencyRecords.key, key),
                    ),
                )
                .limit(1);
            if (!record) {
                continue;
            }
            const now = new Date();
            const staleCutoff = new Date(now.getTime() - PROCESSING_STALE_MS);
            const isExpired = record.expiresAt <= now;
            const isStaleProcessing =
                record.status === "processing" && record.createdAt <= staleCutoff;
            if (isExpired || isStaleProcessing) {
                await db
                    .delete(idempotencyRecords)
                    .where(
                        and(
                            eq(idempotencyRecords.id, record.id),
                            or(
                                lt(idempotencyRecords.expiresAt, now),
                                and(
                                    eq(idempotencyRecords.status, "processing"),
                                    lt(idempotencyRecords.createdAt, staleCutoff),
                                ),
                            ),
                        ),
                    );
                continue;
            }
            if (record.requestHash !== requestHash) {
                throw ApiError.conflict(
                    "IDEMPOTENCY_KEY_REUSED",
                    "同一个 Idempotency-Key 不能用于不同的请求体",
                );
            }
            if (record.status === "processing") {
                throw ApiError.conflict(
                    "IDEMPOTENCY_IN_PROGRESS",
                    "相同请求仍在处理中，请稍后重试",
                );
            }
            return {
                recordId: record.id,
                replay: {
                    status: record.responseStatus ?? 200,
                    body: (
                        record.responseBody ?? {}
                    ) as Record<string, unknown>,
                },
            };
        }
    }

    throw ApiError.conflict(
        "IDEMPOTENCY_IN_PROGRESS",
        "相同请求仍在处理中，请稍后重试",
    );
}

export async function completeIdempotency(input: {
    recordId: string;
    status: number;
    body: Record<string, unknown>;
}): Promise<void> {
    await getDb()
        .update(idempotencyRecords)
        .set({
            status: "completed",
            responseStatus: input.status,
            responseBody: input.body,
        })
        .where(eq(idempotencyRecords.id, input.recordId));
}

export async function abortIdempotency(recordId: string): Promise<void> {
    await getDb()
        .delete(idempotencyRecords)
        .where(eq(idempotencyRecords.id, recordId))
        .catch(() => undefined);
}

export async function cleanupExpiredIdempotencyRecords(): Promise<number> {
    const deleted = await getDb()
        .delete(idempotencyRecords)
        .where(lt(idempotencyRecords.expiresAt, new Date()))
        .returning({ id: idempotencyRecords.id });
    return deleted.length;
}
