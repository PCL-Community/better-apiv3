import {createHash} from "node:crypto";
import {requireThat} from "./protocol.mjs";

export async function request(url, {
    headers, body, limit = 1024 * 1024, allowEmpty = false,
    artifact, timeout = 20_000,
} = {}) {
    const response = await fetch(url, {
        redirect: "error", signal: AbortSignal.timeout(timeout),
        method: body
            ? "POST"
            : "GET", headers, body,
    });
    if (response.status !== 200) {
        await response.body?.cancel();
        if (allowEmpty && response.status === 204) {
            return null;
        }
        throw new Error(`unexpected HTTP status ${response.status}`);
    }
    const hash = artifact
        ? createHash("sha256")
        : null;
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
        size += chunk.length;
        requireThat(size <= (
            artifact?.bytes ?? limit
        ), "response size exceeds limit");
        if (hash) {
            hash.update(chunk);
        } else {
            chunks.push(chunk);
        }
    }
    if (hash) {
        requireThat(
            size === artifact.bytes && hash.digest("hex") === artifact.sha256,
            "downloaded object does not match signed evidence",
        );
        return null;
    }
    return Buffer.concat(chunks);
}
