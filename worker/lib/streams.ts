import { createWriteStream } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

export async function downloadWebStreamToFile(
    stream: ReadableStream<Uint8Array>,
    path: string,
): Promise<void> {
    await pipeline(Readable.fromWeb(stream as never), createWriteStream(path));
}
