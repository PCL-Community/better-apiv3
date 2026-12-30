import { DependencyGuard } from "@/infrastructure/http/dependency";
import { getEnv } from "@/infrastructure/config";
import {
    DeleteObjectCommand,
    GetObjectCommand,
    HeadBucketCommand,
    HeadObjectCommand,
    PutObjectCommand,
    S3Client,
} from "@aws-sdk/client-s3";
import { addAbortSignal, Readable } from "node:stream";

type S3Config = {
    endpoint: string;
    region: string;
    bucket: string;
    accessKeyId: string;
    secretAccessKey: string;
    forcePathStyle: boolean;
};

function readConfig(): S3Config {
    const env = getEnv();
    const required = {
        endpoint: env.S3_ENDPOINT,
        region: env.S3_REGION,
        bucket: env.S3_BUCKET,
        accessKeyId: env.S3_ACCESS_KEY_ID,
        secretAccessKey: env.S3_SECRET_ACCESS_KEY,
    };
    const missing = Object.entries(required)
        .filter(([, value]) => !value)
        .map(([key]) => key);
    if (missing.length > 0) {
        throw new Error(`S3 storage is not configured: ${missing.join(", ")}`);
    }

    return {
        endpoint: required.endpoint!,
        region: required.region!,
        bucket: required.bucket!,
        accessKeyId: required.accessKeyId!,
        secretAccessKey: required.secretAccessKey!,
        forcePathStyle: env.S3_FORCE_PATH_STYLE ?? true,
    };
}

const storage = new DependencyGuard(48);
let client: S3Client | undefined;

function createClient(): S3Client {
    const config = readConfig();
    const instance = new S3Client({
        maxAttempts: 2,
        requestHandler: { connectionTimeout: 4000, socketTimeout: 60000 },
        region: config.region,
        endpoint: config.endpoint,
        forcePathStyle: config.forcePathStyle,
        requestChecksumCalculation: "WHEN_REQUIRED",
        responseChecksumValidation: "WHEN_REQUIRED",
        credentials: {
            accessKeyId: config.accessKeyId,
            secretAccessKey: config.secretAccessKey,
        },
    });
    instance.middlewareStack.add(
        (next) => async (args) =>
            storage.run(
                () => next(args),
                (error) => {
                    const meta = (error as { $metadata?: { httpStatusCode?: number } })?.$metadata;
                    return meta?.httpStatusCode !== undefined
                        ? meta.httpStatusCode >= 500
                        : error instanceof Error
                              && [
                                  "TimeoutError",
                                  "NetworkingError",
                                  "ETIMEDOUT",
                                  "ECONNREFUSED",
                              ].includes(error.name);
                },
            ),
        { step: "initialize", name: "storageCapacity" },
    );
    return instance;
}

function getClient(): S3Client {
    if (!client) {
        client = createClient();
    }
    return client;
}

export function isStorageConfigured(): boolean {
    const env = getEnv();
    return Boolean(
        env.S3_ENDPOINT
        && env.S3_REGION
        && env.S3_BUCKET
        && env.S3_ACCESS_KEY_ID
        && env.S3_SECRET_ACCESS_KEY,
    );
}

export function getStorageBucket(): string {
    return readConfig().bucket;
}

export function getPublicBaseUrl(): string | null {
    const env = getEnv();
    return env.S3_PUBLIC_BASE_URL?.replace(/\/+$/, "") ?? null;
}

export async function headObject(input: {
    bucket?: string;
    key: string;
}): Promise<{ size: number; contentType: string | null; etag: string | null } | null> {
    const config = readConfig();
    try {
        const result = await getClient().send(
            new HeadObjectCommand({
                Bucket: input.bucket ?? config.bucket,
                Key: input.key,
            }),
        );
        return {
            size: Number(result.ContentLength ?? 0),
            contentType: result.ContentType ?? null,
            etag: result.ETag ?? null,
        };
    } catch (error) {
        if (isNotFound(error)) {
            return null;
        }
        throw error;
    }
}

export async function readObjectBytes(input: {
    bucket?: string;
    key: string;
    abortSignal?: AbortSignal;
}): Promise<Uint8Array> {
    const config = readConfig();
    const result = await getClient().send(
        new GetObjectCommand({
            Bucket: input.bucket ?? config.bucket,
            Key: input.key,
        }),
        { abortSignal: input.abortSignal },
    );
    if (!result.Body) {
        throw new Error("S3 object has no body");
    }
    if (input.abortSignal && result.Body instanceof Readable) {
        addAbortSignal(input.abortSignal, result.Body);
    }
    return result.Body.transformToByteArray();
}

export async function readObjectStream(input: {
    bucket?: string;
    key: string;
    abortSignal?: AbortSignal;
}): Promise<ReadableStream<Uint8Array>> {
    const config = readConfig();
    const result = await getClient().send(
        new GetObjectCommand({
            Bucket: input.bucket ?? config.bucket,
            Key: input.key,
        }),
        { abortSignal: input.abortSignal },
    );
    if (!result.Body) {
        throw new Error("S3 object has no body");
    }
    if (input.abortSignal && result.Body instanceof Readable) {
        addAbortSignal(input.abortSignal, result.Body);
    }
    return result.Body.transformToWebStream();
}

export async function putObject(input: {
    bucket?: string;
    key: string;
    body: Uint8Array | ReadableStream<Uint8Array> | import("node:stream").Readable;
    contentType?: string;
    contentDisposition?: string;
    cacheControl?: string;
    ifNoneMatch?: boolean;
    abortSignal?: AbortSignal;
}): Promise<void> {
    const config = readConfig();
    const useConditionalWrite = Boolean(input.ifNoneMatch && getEnv().S3_CONDITIONAL_WRITE);
    try {
        await getClient().send(
            new PutObjectCommand({
                Bucket: input.bucket ?? config.bucket,
                Key: input.key,
                Body: input.body,
                ContentType: input.contentType,
                ContentDisposition: input.contentDisposition,
                CacheControl: input.cacheControl,
                ...(useConditionalWrite ? { IfNoneMatch: "*" } : {}),
            }),
            { abortSignal: input.abortSignal },
        );
    } catch (error) {
        if (useConditionalWrite && isPreconditionFailed(error)) {
            return;
        }
        throw error;
    }
}

export async function headBucket(bucket?: string, abortSignal?: AbortSignal): Promise<boolean> {
    const config = readConfig();
    try {
        await getClient().send(new HeadBucketCommand({ Bucket: bucket ?? config.bucket }), {
            abortSignal,
        });
        return true;
    } catch {
        return false;
    }
}

export async function deleteObject(input: { bucket?: string; key: string }): Promise<void> {
    const config = readConfig();
    await getClient().send(
        new DeleteObjectCommand({
            Bucket: input.bucket ?? config.bucket,
            Key: input.key,
        }),
    );
}

function isNotFound(error: unknown): boolean {
    return (
        typeof error === "object"
        && error !== null
        && "$metadata" in error
        && (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404
    );
}

function isPreconditionFailed(error: unknown): boolean {
    return (
        typeof error === "object"
        && error !== null
        && "$metadata" in error
        && (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 412
    );
}
