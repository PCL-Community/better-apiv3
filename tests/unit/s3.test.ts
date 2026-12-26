import {
    completeMultipartUpload,
    deleteObject,
    readObjectBytes,
} from "@/infrastructure/storage/s3";
import { PassThrough } from "node:stream";
import { buffer } from "node:stream/consumers";
import { expect, it, vi } from "vitest";

const send = vi.hoisted(() => vi.fn());

vi.mock("@/infrastructure/env",
    () => (
        {
            getEnv: () => (
                {
                    S3_ENDPOINT: "https://storage.invalid",
                    S3_REGION: "test",
                    S3_BUCKET: "objects",
                    S3_STAGING_BUCKET: "staging",
                    S3_ACCESS_KEY_ID: "test",
                    S3_SECRET_ACCESS_KEY: "test",
                }
            ),
        }
    ),
);

vi.mock("@aws-sdk/client-s3",
    async (importOriginal) => (
        {
            ...await importOriginal<typeof import("@aws-sdk/client-s3")>(),
            S3Client: class {
                send = send;
            },
        }
    ),
);

it("submits parts by part number even when uploads finish out of order", async () => {
    await completeMultipartUpload({
        key: "example",
        uploadId: "session",
        parts: [{ partNumber: 2, etag: "second" }, { partNumber: 1, etag: "first" }],
    });
    expect(send.mock.lastCall?.[0].input.MultipartUpload.Parts).toEqual([
        { PartNumber: 1, ETag: "first" },
        { PartNumber: 2, ETag: "second" },
    ]);
});

it("cancels an object body that stalls after the headers arrive", async () => {
    const controller = new AbortController();
    const body = new PassThrough();
    const started = Promise.withResolvers<void>();
    send.mockResolvedValueOnce({
        Body: Object.assign(body, {
            transformToByteArray: () => {
                started.resolve();
                return buffer(body);
            },
        }),
    });
    const result = readObjectBytes({ key: "manifest", abortSignal: controller.signal });
    await started.promise;
    controller.abort();
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
    expect(body.destroyed).toBe(true);
});

it("reports failed storage deletions so cleanup can retry", async () => {
    send.mockRejectedValueOnce(new Error("offline"));
    await expect(deleteObject({ key: "example" })).rejects.toThrow("offline");
});
