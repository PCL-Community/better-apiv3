import { type Database, getDb } from "@/infrastructure/db";
import {
    artifacts,
    automationFiles as files,
    automationPendingObjects as pending,
    type AutomationPlan,
    automationPlans as plans,
    projects,
} from "@/infrastructure/db/schema";
import { getEnv } from "@/infrastructure/env";
import { ApiError } from "@/infrastructure/http/errors";
import { detectArtifactFormat, validateArtifactFormat } from "@/infrastructure/storage/formats";
import { cleanupPendingObjects } from "@/infrastructure/storage/pending";
import { checkStorageQuota } from "@/infrastructure/storage/quota";
import { getStorageBucket, putObject } from "@/infrastructure/storage/s3";
import { and, count, eq, sql } from "drizzle-orm";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import {
    type AutomationSettings,
    type FileInfo,
    fileSchema,
    parseApproval,
    sha256,
    targetKey,
} from "./protocol";
import { conflict, missing, readConfig, targetsFor } from "./service";

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

const issuer = "https://token.actions.githubusercontent.com";
const jwks = createRemoteJWKSet(new URL(issuer + "/.well-known/jwks"));

export async function verifyReceipt(
    token: string,
    plan: AutomationPlan,
    settings: AutomationSettings,
    metadata: string,
) {
    const a = parseApproval(plan.approval);
    const ref = "refs/heads/" + a.ref;
    const workflow = (name: string) => `${a.repository}/.github/workflows/${name}@${ref}`;
    const audience = `apiv3:v1:${a.id}:${sha256(plan.approval)}:${sha256(metadata)}`;
    const { payload: claims } = await jwtVerify(token, jwks, {
        issuer,
        audience,
        algorithms: ["RS256"],
        maxTokenAge: "6m",
        requiredClaims: ["exp", "iat", "jti"],
        clockTolerance: 5,
    }).catch(() => {
        throw ApiError.unauthorized("构建身份无效");
    });
    if (
        claims.aud !== audience ||
        claims.repository !== a.repository ||
        claims.repository_id !== String(a.repositoryId) ||
        claims.sha !== a.commit ||
        claims.ref !== ref ||
        claims.event_name !== "workflow_dispatch" ||
        (
            plan.state === "dispatching" && !plan.runId
                ? typeof claims.run_id !== "string" || !/^[1-9]\d*$/.test(claims.run_id) ||
        !Number.isSafeInteger(Number(claims.run_id))
        || plan.pastRuns.includes(Number(claims.run_id))
                : claims.run_id !== String(plan.runId)
        ) ||
        claims.run_attempt !== String(plan.runAttempt) ||
        claims.workflow_ref !== workflow(a.workflow) ||
        claims.workflow_sha !== a.commit ||
        (
            claims.ref_protected !== "true" && claims.ref_protected !== true
        ) ||
        (
            claims.job_workflow_ref !== undefined &&
            (
                ![a.workflow, ...settings.reusableWorkflows]
                    .map(workflow)
                    .includes(String(claims.job_workflow_ref)) ||
                claims.job_workflow_sha !== a.commit
            )
        )
    ) {
        throw ApiError.forbidden("BUILD_IDENTITY_INVALID", "构建身份与计划不符");
    }
}

async function withVerifiedFile(
    body: ReadableStream<Uint8Array>,
    file: FileInfo,
    signal: AbortSignal,
    store: (path: string) => Promise<void>,
) {
    const dir = await mkdtemp(join(tmpdir(), "release-file-"));
    const path = join(dir, "part");
    const hash = createHash("sha256");
    let count = 0;
    let header = Buffer.alloc(0);
    try {
        async function* checked() {
            const reader = body.getReader();
            try {
                for (; ;) {
                    const { value, done } = await reader.read();
                    if (done) {
                        break;
                    }
                    count += value.length;
                    if (count > file.bytes) {
                        throw conflict("收到的文件过大");
                    }
                    if (header.length < 512) {
                        header = Buffer.concat([header, value.subarray(0, 512 - header.length)]);
                    }
                    hash.update(value);
                    yield value;
                }
            } finally {
                await reader.cancel().catch(() => {
                });
            }
        }

        await pipeline(
            checked(),
            createWriteStream(path, { flags: "wx", mode: 0o600 }),
            { signal },
        );
        if (count !== file.bytes || hash.digest("hex") !== file.sha256) {
            throw conflict("文件大小或 SHA-256 不匹配");
        }
        if (file.target) {
            const format = detectArtifactFormat(file.name, header);
            if (
                !format ||
                file.target.format !== format ||
                validateArtifactFormat(file.target.packageFormat, format)
            ) {
                throw conflict("文件与更新格式不符");
            }
        }
        await store(path);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}

async function storeReservedFile(
    path: string,
    reserved: { id: string },
    save: (tx: Tx) => Promise<void>,
) {
    let uploaded = false;
    try {
        await getDb().transaction(async (tx) => {
            // The uncommitted delete keeps the reservation visible but locked during the PUT.
            const [claim] = await tx.delete(pending).where(eq(pending.id, reserved.id))
                .returning({ key: pending.objectKey });
            if (!claim) {
                throw conflict("上传已过期");
            }
            await putObject({
                bucket: getStorageBucket(),
                key: claim.key,
                body: createReadStream(path),
                contentType: "application/octet-stream",
                cacheControl: "public, max-age=31536000, immutable",
            });
            uploaded = true;
            await save(tx);
        });
    } catch (error) {
        if (uploaded) {
            await cleanupPendingObjects([reserved]);
        }
        throw error;
    }
}

export async function receiveFile(planId: string, req: Request) {
    const token = req.headers.get("authorization")?.match(/^Bearer ([\w.-]+)$/)?.[1];
    const encoded = req.headers.get("x-artifact-metadata");
    if (!token || !encoded || encoded.length > 4096 || !req.body) {
        throw ApiError.unauthorized();
    }
    const metadata = Buffer.from(encoded, "base64url").toString("utf8");
    let input: unknown;
    try {
        if (Buffer.from(metadata).toString("base64url") !== encoded) {
            throw new Error();
        }
        input = JSON.parse(metadata);
    } catch {
        throw ApiError.badRequest("INVALID_METADATA", "文件元数据格式错误");
    }
    const f = fileSchema.parse(input);
    const env = getEnv();
    if (String(f.bytes) !== req.headers.get("content-length") || f.bytes > env.UPLOAD_MAX_BYTES) {
        throw ApiError.badRequest("INVALID_FILE_SIZE", "缺少文件长度或已超过大小上限");
    }
    const db = getDb();
    const [plan] = await db.select().from(plans).where(eq(plans.id, planId));
    if (!plan || (
        plan.state !== "dispatching" && (
                       !plan.runId || plan.state !== "building"
                   )
    )) {
        throw missing();
    }
    const config = await readConfig(plan.channelId);
    const a = parseApproval(plan.approval);
    if (
        config.revision !== plan.revision ||
        Date.parse(a.expiresAt) <= Date.now() ||
        (
            !a.publishGithub && f.publish
        ) ||
        (
            f.repository &&
            (
                !a.repositories?.includes(f.repository) ||
                !a.targets.some((t) => t.platform === "linux" && t.arch === f.arch)
            )
        ) ||
        (
            f.sparkle && (
                          !a.sparkle || !a.macBuildNumber ||
                          f.sparkleVersion !== String(a.macBuildNumber)
                      )
        ) ||
        (
            a.sparkle && f.target?.platform === "macos" && !f.sparkle
        )
    ) {
        throw conflict("已过期或不允许上传");
    }
    await verifyReceipt(token, plan, config.settings, metadata);
    if (plan.state === "dispatching") {
        throw ApiError.unavailable("RUN_RECOVERY_PENDING", "正在确认本次构建的运行编号，请稍后重试");
    }
    const targets = await targetsFor(db, a.projectId, config.settings);
    const target = f.target;
    const targetId = target
        ? targets.find((t) => targetKey(t) === targetKey(target))?.id
        : null;
    if (target && !targetId) {
        throw conflict("目标不在计划内");
    }

    const objectKey = `automation/${a.projectId}/${f.sha256}/${f.name}`;

    async function received(reader: Pick<typeof db, "select" | "execute">) {
        const matches = eq(files.planId, planId);
        const [prev] = await reader
            .select({ metadata: files.metadata })
            .from(files)
            .where(and(matches, eq(files.name, f.name)));
        if (prev) {
            if (prev.metadata !== metadata) {
                throw conflict("同名文件内容冲突");
            }
            return true;
        }
        if (
            targetId &&
            (
                await reader
                    .select({ id: files.targetId })
                    .from(files)
                    .where(and(matches, eq(files.targetId, targetId)))
            ).length
        ) {
            throw conflict("该目标已上传");
        }
        const [total] = await reader.select({ files: count() }).from(files).where(matches);
        if ((
                total?.files ?? 0
            ) >= 128) {
            throw conflict("文件数量超过上限");
        }
        await checkStorageQuota(reader, a.projectId, f.bytes, objectKey);
        return false;
    }

    const checkActiveUpload = async (tx: Tx) => {
        await tx.select({ id: projects.id })
            .from(projects)
            .where(eq(projects.id, a.projectId))
            .for("update");
        const [active] = await tx.select().from(plans).where(eq(plans.id, planId)).for("update");
        if (
            active?.state !== "building" ||
            active.runId !== plan.runId ||
            active.runAttempt !== plan.runAttempt ||
            active.buildNumber !== plan.buildNumber
        ) {
            throw conflict("任务已停止");
        }
        return received(tx);
    };

    const save = async (tx: Tx) => {
        if (await checkActiveUpload(tx)) {
            return;
        }
        await tx.insert(files).values({
            planId,
            name: f.name,
            size: f.bytes,
            targetId,
            objectKey,
            metadata,
            token,
        });
        if (targetId && target) {
            await tx.insert(artifacts).values({
                organizationId: a.orgId,
                projectId: a.projectId,
                releaseId: planId,
                targetId,
                fileName: f.name,
                objectKey,
                sha256: f.sha256,
                size: f.bytes,
                format: target.format,
            });
        }
    };

    if (await received(db)) {
        return;
    }
    await withVerifiedFile(req.body, f, req.signal, async (path) => {
        const reserved = await db.transaction(async (tx) => {
            if (await checkActiveUpload(tx)) {
                return;
            }
            const [row] = await tx.insert(pending).values({
                projectId: a.projectId,
                objectKey,
                size: f.bytes,
                checkAt: sql`now() + interval '15 minutes'`,
            }).returning({ id: pending.id });
            return row!;
        });
        if (reserved) {
            await storeReservedFile(path, reserved, save);
        }
    });
}
