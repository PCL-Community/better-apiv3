import { getConfig } from "@/infrastructure/config";
import { getStorageBucket, readObjectStream } from "@/infrastructure/storage/s3";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { statfs } from "node:fs/promises";
import { dirname } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { JobError } from "./errors";

export async function downloadPackage(input: {
    key: string;
    path: string;
    expectedBytes: number;
    expectedSha256: string;
    signal: AbortSignal;
}) {
    const disk = await statfs(dirname(input.path));
    if (disk.bavail * disk.bsize - input.expectedBytes < getConfig().upload.reservedDiskSpace) {
        throw new JobError("REPO_TEMP_SPACE_LOW", "软件包处理所需临时空间不足", true);
    }
    input.signal.throwIfAborted();
    const stream = await readObjectStream({
        bucket: getStorageBucket(),
        key: input.key,
        abortSignal: input.signal,
    });
    const sha256 = createHash("sha256");
    const sha512 = createHash("sha512");
    let head = Buffer.alloc(0);
    let size = 0;
    await pipeline(
        Readable.fromWeb(stream as never),
        async function* (source: AsyncIterable<Uint8Array>) {
            for await (const chunk of source) {
                size += chunk.byteLength;
                if (size > input.expectedBytes) {
                    throw new Error("软件包大小超过声明值");
                }
                if (head.length < 512) {
                    head = Buffer.concat([head, chunk.subarray(0, 512 - head.length)]);
                }
                sha256.update(chunk);
                sha512.update(chunk);
                yield chunk;
            }
        },
        createWriteStream(input.path, { flags: "wx", mode: 0o600 }),
        { signal: input.signal },
    );
    if (size !== input.expectedBytes || sha256.digest("hex") !== input.expectedSha256) {
        throw new Error("软件包大小或摘要与构建记录不符");
    }
    return { size, head, sha512: sha512.digest("hex") };
}
