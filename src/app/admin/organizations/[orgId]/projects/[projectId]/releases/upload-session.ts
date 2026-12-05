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
): Promise<string> {
    const hasher = await createSHA256();
    const chunkSize = 8 * 1024 * 1024;
    let offset = 0;
    while (offset < file.size) {
        const end = Math.min(file.size, offset + chunkSize);
        const buffer = await file.slice(offset, end).arrayBuffer();
        hasher.update(new Uint8Array(buffer));
        offset = end;
        onProgress(Math.floor((
                                  offset / file.size
                              ) * 100));
        await new Promise((resolve) => setTimeout(resolve, 0));
    }
    return hasher.digest("hex");
}

export async function uploadSessionFile(input: {
    organizationId: string;
    projectId: string;
    session: UploadSessionResponse;
    file: File;
    onProgress: (percent: number) => void;
}): Promise<JobResponse> {
    const { organizationId, projectId, session, file, onProgress } = input;
    if (session.upload.mode === "server") {
        const response = await fetch(
            `/api/v3/organizations/${organizationId}/projects/${projectId}/upload-sessions/${session.id}/content`,
            {
                method: "POST",
                headers: { "content-type": "application/octet-stream" },
                body: file,
            },
        );
        if (!response.ok) {
            throw new Error(await readError(response));
        }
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
                const index = nextPart++;
                if (index >= session.partCount) {
                    return;
                }
                const part = session.upload.parts[index];
                if (!part) {
                    throw new Error("缺少分片预签名地址");
                }
                const start = index * partSize;
                const end = Math.min(file.size, start + partSize);
                const chunk = file.slice(start, end);
                const response = await fetch(part.url, {
                    method: "PUT",
                    headers: { "content-type": "application/octet-stream" },
                    body: chunk,
                });
                if (!response.ok) {
                    throw new Error(`分片 ${part.partNumber} 上传失败`);
                }
                const etag = response.headers.get("etag");
                if (!etag) {
                    throw new Error("对象存储没有返回 ETag，请检查 CORS ExposeHeaders");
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
