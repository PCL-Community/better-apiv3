import { apiFetch } from "@/lib/api";
import type { JobResponse } from "@/modules/jobs/schemas";
import { createSHA256 } from "hash-wasm";

export type UploadSessionResponse = {
    id: string;
    purpose: string;
    state: string;
    fileName: string;
    size: number;
    sha256: string;
    partSize: number;
    partCount: number;
    expiresAt: string;
    createdAt: string;
    upload: {
        mode: "presigned" | "server";
        uploadId: string | null;
        parts: Array<{ partNumber: number; url: string }>;
    };
};

export async function sha256File(
    file: File,
    onProgress: (percent: number) => void,
    signal?: AbortSignal,
): Promise<string> {
    const hasher = await createSHA256();
    const chunkSize = 8 * 1024 * 1024;
    let offset = 0;
    while (offset < file.size) {
        signal?.throwIfAborted();
        const end = Math.min(file.size, offset + chunkSize);
        const buffer = await file.slice(offset, end).arrayBuffer();
        hasher.update(new Uint8Array(buffer));
        offset = end;
        onProgress(Math.floor((
                                  offset / file.size
                              ) * 100));
        await new Promise((resolve) => setTimeout(resolve, 0));
    }
    signal?.throwIfAborted();
    return hasher.digest("hex");
}

export type UploadSessionErrorMessages = {
    missingPresignedPartUrl: string;
    partUploadFailed: (partNumber: number) => string;
    missingStorageEtag: string;
};

type UploadInput = {
    organizationId: string;
    projectId: string;
    session: UploadSessionResponse;
    file: File;
    onProgress: (percent: number) => void;
    errors?: UploadSessionErrorMessages;
    signal?: AbortSignal;
};

export async function uploadSessionFile(input: UploadInput): Promise<JobResponse> {
    const controller = new AbortController();
    const signal = input.signal
        ? AbortSignal.any([controller.signal, input.signal])
        : controller.signal;
    try {
        signal.throwIfAborted();
        return await transfer(input, signal);
    } catch (error) {
        controller.abort();
        const { organizationId, projectId, session } = input;
        void apiFetch(
            `/api/v3/organizations/${organizationId}/projects/${projectId}/upload-sessions/${session.id}/aborts`,
            { method: "POST" },
        ).catch(() => undefined);
        throw error;
    }
}

async function transfer(input: UploadInput, signal: AbortSignal): Promise<JobResponse> {
    const { organizationId, projectId, session, file, onProgress, errors } = input;
    if (session.upload.mode === "server") {
        const url = `/api/v3/organizations/${organizationId}/projects/${projectId}/upload-sessions/${session.id}/content`;
        if (typeof XMLHttpRequest !== "undefined") {
            const completed = await new Promise<{ job: JobResponse }>((resolve, reject) => {
                const xhr = new XMLHttpRequest();
                xhr.open("POST", url, true);
                xhr.withCredentials = true;
                xhr.setRequestHeader("content-type", "application/octet-stream");
                xhr.upload.onprogress = (event) => {
                    if (event.lengthComputable && event.total > 0) {
                        onProgress(Math.floor((
                                                  event.loaded / event.total
                                              ) * 100));
                    }
                };
                xhr.onload = () => {
                    if (xhr.status >= 200 && xhr.status < 300) {
                        onProgress(100);
                        try {
                            resolve(JSON.parse(xhr.responseText) as { job: JobResponse });
                        } catch {
                            reject(new Error(`HTTP ${xhr.status}`));
                        }
                        return;
                    }
                    try {
                        const payload = JSON.parse(xhr.responseText) as {
                            detail?: string;
                            title?: string;
                        };
                        reject(new Error(payload.detail ?? payload.title ?? `HTTP ${xhr.status}`));
                    } catch {
                        reject(new Error(`HTTP ${xhr.status}`));
                    }
                };
                xhr.onerror = () => reject(new Error("Network error during upload"));
                const abort = () => xhr.abort();
                xhr.onabort = () => reject(signal.reason);
                xhr.onloadend = () => signal.removeEventListener("abort", abort);
                signal.addEventListener("abort", abort, { once: true });
                xhr.send(file);
            });
            return completed.job;
        }
        const response = await fetch(url, {
            method: "POST",
            credentials: "same-origin",
            headers: { "content-type": "application/octet-stream" },
            body: file,
            signal,
        });
        if (!response.ok) {
            throw new Error(await readError(response));
        }
        onProgress(100);
        const completed = (
            await response.json()
        ) as { job: JobResponse };
        return completed.job;
    }

    const partSize = session.partSize;
    const parts: Array<{ partNumber: number; etag: string }> = [];
    let uploadedBytes = 0;
    let nextPart = 0;
    const concurrency = 3;
    const workers = Array.from(
        { length: Math.min(concurrency, session.partCount) },
        async () => {
            while (true) {
                signal.throwIfAborted();
                const index = nextPart++;
                if (index >= session.partCount) {
                    return;
                }
                const part = session.upload.parts[index];
                if (!part) {
                    throw new Error(
                        errors?.missingPresignedPartUrl ?? "Missing presigned upload URL for part",
                    );
                }
                const start = index * partSize;
                const end = Math.min(file.size, start + partSize);
                const chunk = file.slice(start, end);
                const response = await fetch(part.url, {
                    method: "PUT",
                    headers: { "content-type": "application/octet-stream" },
                    body: chunk,
                    signal,
                });
                if (!response.ok) {
                    throw new Error(
                        errors?.partUploadFailed(part.partNumber) ??
                        `Failed to upload part ${part.partNumber}`,
                    );
                }
                signal.throwIfAborted();
                const etag = response.headers.get("etag");
                if (!etag) {
                    throw new Error(
                        errors?.missingStorageEtag ??
                        "Object storage did not return an ETag; check CORS ExposeHeaders",
                    );
                }
                parts.push({ partNumber: part.partNumber, etag });
                uploadedBytes += chunk.size;
                onProgress(Math.floor((
                                          uploadedBytes / file.size
                                      ) * 100));
            }
        },
    );
    await Promise.all(workers);
    const completed = await apiFetch<UploadSessionResponse & { job: JobResponse }>(
        `/api/v3/organizations/${organizationId}/projects/${projectId}/upload-sessions/${session.id}/completions`,
        {
            method: "POST",
            signal,
            body: JSON.stringify({
                parts: parts.sort((a, b) => a.partNumber - b.partNumber),
            }),
        },
    );
    return completed.job;
}

export async function readError(response: Response): Promise<string> {
    try {
        const payload = (
            await response.json()
        ) as { detail?: string; title?: string };
        return payload.detail ?? payload.title ?? `HTTP ${response.status}`;
    } catch {
        return `HTTP ${response.status}`;
    }
}
