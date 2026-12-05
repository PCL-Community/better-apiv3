import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

export async function hashWebStream(
    stream: ReadableStream<Uint8Array>,
    onProgress?: (read: number) => void,
): Promise<{ sha256: string; size: number }> {
    const hash = createHash("sha256");
    let size = 0;
    let lastReported = 0;
    for await (const chunk of stream as unknown as AsyncIterable<Uint8Array>) {
        hash.update(chunk);
        size += chunk.byteLength;
        if (onProgress && size - lastReported > 8 * 1024 * 1024) {
            lastReported = size;
            onProgress(size);
        }
    }
    onProgress?.(size);
    return { sha256: hash.digest("hex"), size };
}

export async function hashFile(path: string): Promise<string> {
    const hash = createHash("sha256");
    await pipeline(createReadStream(path), hash);
    return hash.digest("hex");
}

export async function downloadWebStreamToFile(
    stream: ReadableStream<Uint8Array>,
    path: string,
): Promise<void> {
    await pipeline(Readable.fromWeb(stream as never), createWriteStream(path));
}
