import { getDb } from "@/infrastructure/db";
import {
    automationChannels,
    automationFiles,
    automationPendingObjects,
    automationPlans,
    projects,
} from "@/infrastructure/db/schema";
import { getLogger } from "@/infrastructure/http/logger";
import { checkStorageQuota } from "@/infrastructure/storage/quota";
import { putObject, readObjectStream } from "@/infrastructure/storage/s3";
import { and, eq } from "drizzle-orm";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { type Approval, type FileInfo, parseApproval, sha256, targetKey } from "./protocol";

const run = promisify(execFile);
type Source = { objectKey: string; meta: FileInfo };
type Patch = {
    name: string;
    size: number;
    sha256: string;
    baseSha256: string;
    targetSha256: string;
    urls: string[];
};
type Derived = { patch: Patch; objectKey: string; reservation: string };

async function digest(path: string) {
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(path)) {
        hash.update(chunk);
    }
    return hash.digest("hex");
}

export async function createVerifiedPatch(
    base: string,
    target: string,
    directory: string,
    expected: string,
) {
    const patch = join(directory, "update.patch");
    const applied = join(directory, "applied");
    await run("bsdiff", [base, target, patch], { timeout: 180_000, killSignal: "SIGKILL" });
    const { size } = await stat(patch);
    const full = (await stat(target)).size;
    if (size >= full || !size) {
        return null;
    }
    await run("bspatch", [base, applied, patch], { timeout: 45_000, killSignal: "SIGKILL" });
    if ((await stat(applied)).size !== full || (await digest(applied)) !== expected) {
        throw new Error("增量补丁校验失败");
    }
    return { path: patch, size, sha256: await digest(patch) };
}

async function download(path: string, key: string, expected: string, bytes: number) {
    const stream = await readObjectStream({ key });
    await pipeline(Readable.fromWeb(stream as never), createWriteStream(path, { flags: "wx" }), {
        signal: AbortSignal.timeout(120_000),
    });
    if ((await stat(path)).size !== bytes || (await digest(path)) !== expected) {
        throw new Error("生成补丁的安装包与发布索引不匹配");
    }
}

export async function generateDeltas(a: Approval, files: Source[], cdn: string) {
    const derived = new Map<string, Derived>();
    const windows = files.filter(
        (f) => f.meta.target?.platform === "windows" && f.meta.target.format === "single_file",
    );
    if (!windows.length) {
        return derived;
    }
    const db = getDb();
    const [prior] = await db
        .select({ plan: automationPlans })
        .from(automationChannels)
        .innerJoin(automationPlans, eq(automationPlans.id, automationChannels.currentId))
        .where(
            and(
                eq(automationChannels.channelId, a.channelId),
                eq(automationChannels.paused, false),
            ),
        );
    const plan = prior?.plan;
    if (!plan?.indexBytes || !plan.publishedAt || sha256(plan.indexBytes) !== plan.indexSha) {
        return derived;
    }
    const previous = parseApproval(plan.approval);
    if (
        previous.repositoryId !== a.repositoryId
        || previous.epoch !== a.epoch
        || previous.policyVersion !== a.policyVersion
        || previous.projectId !== a.projectId
    ) {
        return derived;
    }
    const { targets } = JSON.parse(plan.indexBytes) as {
        targets: (NonNullable<FileInfo["target"]> & FileInfo)[];
    };
    for (const { objectKey, meta } of windows) {
        const base = targets.find(
            (t) => targetKey(t) === targetKey(meta.target!) && t.format === "single_file",
        );
        if (
            !base
            || base.sha256 === meta.sha256
            || Math.max(base.bytes, meta.bytes) > 256 * 1024 ** 2
        ) {
            continue;
        }
        let directory: string | undefined;
        try {
            directory = await mkdtemp(join(tmpdir(), "apiv3-delta-"));
            const old = join(directory, "base");
            const next = join(directory, "target");
            const prefix = `automation/${a.projectId}/`;
            await download(old, `${prefix + base.sha256}/${base.name}`, base.sha256, base.bytes);
            await download(next, objectKey, meta.sha256, meta.bytes);
            const result = await createVerifiedPatch(old, next, directory, meta.sha256);
            if (!result) {
                continue;
            }
            const name = `${base.sha256}_${meta.sha256}.patch`;
            const key = `${prefix + result.sha256}/${name}`;
            const patch = {
                name,
                size: result.size,
                sha256: result.sha256,
                baseSha256: base.sha256,
                targetSha256: meta.sha256,
                urls: [`${cdn}/${key}`],
            };
            if (
                files.some((f) => f.meta.name === name)
                || [...derived.values()].some((d) => d.patch.name === name)
            ) {
                continue;
            }
            const reservation = await db.transaction(async (tx) => {
                await tx
                    .select({ id: projects.id })
                    .from(projects)
                    .where(eq(projects.id, a.projectId))
                    .for("update");
                await checkStorageQuota(tx, a.projectId, result.size, key);
                const [row] = await tx
                    .insert(automationPendingObjects)
                    .values({
                        projectId: a.projectId,
                        objectKey: key,
                        size: result.size,
                        checkAt: new Date(Date.now() + 3600_000),
                    })
                    .returning();
                return row!.id;
            });
            await putObject({
                key,
                body: createReadStream(/* turbopackIgnore: true */ result.path),
                contentType: "application/octet-stream",
                cacheControl: "public, max-age=31536000, immutable",
            });
            derived.set(meta.name, { patch, objectKey: key, reservation });
        } catch (err) {
            getLogger().warn(
                { err, planId: a.id, file: meta.name },
                "Delta unavailable, retaining full download",
            );
        } finally {
            if (directory) {
                await rm(directory, { recursive: true, force: true });
            }
        }
    }
    return derived;
}

export async function saveDeltas(
    tx: Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0],
    planId: string,
    entries: Map<string, Derived>,
) {
    for (const { objectKey, patch, reservation } of entries.values()) {
        const [row] = await tx
            .delete(automationPendingObjects)
            .where(eq(automationPendingObjects.id, reservation))
            .returning();
        if (row?.objectKey !== objectKey) {
            throw new Error("补丁存储预留已过期");
        }
        await tx.insert(automationFiles).values({
            planId,
            objectKey,
            name: patch.name,
            derived: true,
            size: patch.size,
            metadata: JSON.stringify(patch),
            token: "",
        });
    }
}
