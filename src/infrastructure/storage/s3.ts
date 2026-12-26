import { getEnv } from "@/infrastructure/env";
import {
    AbortMultipartUploadCommand,
    CompleteMultipartUploadCommand,
    CopyObjectCommand,
    CreateMultipartUploadCommand,
    DeleteObjectCommand,
    GetObjectCommand,
    HeadBucketCommand,
    HeadObjectCommand,
    ListObjectsV2Command,
    PutObjectCommand,
    S3Client,
    UploadPartCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { addAbortSignal, Readable } from "node:stream";

type S3Config = {
    endpoint: string;
    publicEndpoint: string;
    region: string;
    bucket: string;
    stagingBucket: string;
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
        publicEndpoint: env.S3_PUBLIC_ENDPOINT ?? required.endpoint!,
        region: required.region!,
        bucket: required.bucket!,
        stagingBucket: env.S3_STAGING_BUCKET ?? required.bucket!,
        accessKeyId: required.accessKeyId!,
        secretAccessKey: required.secretAccessKey!,
        forcePathStyle: env.S3_FORCE_PATH_STYLE ?? true,
    };
}

let internalClient: S3Client | undefined;
let publicClient: S3Client | undefined;

function createClient(endpoint: string): S3Client {
    const config = readConfig();
    return new S3Client({
        region: config.region,
        endpoint,
        forcePathStyle: config.forcePathStyle,
        requestChecksumCalculation: "WHEN_REQUIRED",
        responseChecksumValidation: "WHEN_REQUIRED",
        credentials: {
            accessKeyId: config.accessKeyId,
            secretAccessKey: config.secretAccessKey,
        },
    });
}

function getInternalClient(): S3Client {
    if (!internalClient) {
        internalClient = createClient(readConfig().endpoint);
    }
    return internalClient;
}

function getPublicClient(): S3Client {
    if (!publicClient) {
        publicClient = createClient(readConfig().publicEndpoint);
    }
    return publicClient;
}

export function isStorageConfigured(): boolean {
    const env = getEnv();
    return Boolean(
        env.S3_ENDPOINT &&
        env.S3_REGION &&
        env.S3_BUCKET &&
        env.S3_ACCESS_KEY_ID &&
        env.S3_SECRET_ACCESS_KEY,
    );
}

export function getStorageBucket(): string {
    return readConfig().bucket;
}

export function getStagingBucket(): string {
    return readConfig().stagingBucket;
}

export function getPublicBaseUrl(): string | null {
    const env = getEnv();
    return env.S3_PUBLIC_BASE_URL?.replace(/\/+$/, "") ?? null;
}

export async function createMultipartUpload(input: {
    bucket?: string;
    key: string;
    contentType: string;
    metadata?: Record<string, string>;
}): Promise<string> {
    const config = readConfig();
    const result = await getInternalClient().send(
        new CreateMultipartUploadCommand({
            Bucket: input.bucket ?? config.stagingBucket,
            Key: input.key,
            ContentType: input.contentType,
            Metadata: input.metadata,
        }),
    );
    if (!result.UploadId) {
        throw new Error("S3 did not return an upload id");
    }
    return result.UploadId;
}

export async function presignUploadParts(input: {
    bucket?: string;
    key: string;
    uploadId: string;
    partNumbers: number[];
    expiresIn: number;
}): Promise<Array<{ partNumber: number; url: string }>> {
    const config = readConfig();
    const bucket = input.bucket ?? config.stagingBucket;
    return Promise.all(
        input.partNumbers.map(async (partNumber) => (
            {
                partNumber,
                url: await getSignedUrl(
                    getPublicClient(),
                    new UploadPartCommand({
                        Bucket: bucket,
                        Key: input.key,
                        UploadId: input.uploadId,
                        PartNumber: partNumber,
                    }),
                    { expiresIn: input.expiresIn },
                ),
            }
        )),
    );
}

export async function completeMultipartUpload(input: {
    bucket?: string;
    key: string;
    uploadId: string;
    parts: Array<{ partNumber: number; etag: string }>;
}): Promise<void> {
    const config = readConfig();
    await getInternalClient().send(
        new CompleteMultipartUploadCommand({
            Bucket: input.bucket ?? config.stagingBucket,
            Key: input.key,
            UploadId: input.uploadId,
            MultipartUpload: {
                Parts: input.parts.toSorted((a, b) => a.partNumber - b.partNumber).map((part) => (
                    {
                        PartNumber: part.partNumber,
                        ETag: part.etag,
                    }
                )),
            },
        }),
    );
}

export async function abortMultipartUpload(input: {
    bucket?: string;
    key: string;
    uploadId: string;
}): Promise<void> {
    const config = readConfig();
    await getInternalClient()
        .send(
            new AbortMultipartUploadCommand({
                Bucket: input.bucket ?? config.stagingBucket,
                Key: input.key,
                UploadId: input.uploadId,
            }),
        )
        .catch(() => undefined);
}

export async function headObject(input: {
    bucket?: string;
    key: string;
}): Promise<{ size: number; contentType: string | null; etag: string | null } | null> {
    const config = readConfig();
    try {
        const result = await getInternalClient().send(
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

export async function readObjectHead(input: {
    bucket?: string;
    key: string;
    bytes?: number;
}): Promise<Uint8Array> {
    const config = readConfig();
    const result = await getInternalClient().send(
        new GetObjectCommand({
            Bucket: input.bucket ?? config.bucket,
            Key: input.key,
            Range: `bytes=0-${Math.max(
                0,
                (
                    input.bytes ?? 512
                ) - 1,
            )}`,
        }),
    );
    if (!result.Body) {
        throw new Error("S3 object has no body");
    }
    return result.Body.transformToByteArray();
}

export async function readObjectBytes(input: {
    bucket?: string;
    key: string;
    abortSignal?: AbortSignal;
}): Promise<Uint8Array> {
    const config = readConfig();
    const result = await getInternalClient().send(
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
}): Promise<ReadableStream<Uint8Array>> {
    const config = readConfig();
    const result = await getInternalClient().send(
        new GetObjectCommand({
            Bucket: input.bucket ?? config.bucket,
            Key: input.key,
        }),
    );
    if (!result.Body) {
        throw new Error("S3 object has no body");
    }
    return result.Body.transformToWebStream();
}

function encodeCopySource(bucket: string, key: string): string {
    const encodedKey = key
        .split("/")
        .map((segment) => encodeURIComponent(segment))
        .join("/");
    return `${encodeURIComponent(bucket)}/${encodedKey}`;
}

export async function copyObject(input: {
    sourceBucket?: string;
    sourceKey: string;
    destinationBucket?: string;
    destinationKey: string;
    contentType?: string;
    contentDisposition?: string;
    cacheControl?: string;
    metadata?: Record<string, string>;
    copySourceIfMatch?: string;
}): Promise<void> {
    const config = readConfig();
    await getInternalClient().send(
        new CopyObjectCommand({
            Bucket: input.destinationBucket ?? config.bucket,
            CopySource: encodeCopySource(
                input.sourceBucket ?? config.stagingBucket,
                input.sourceKey,
            ),
            ...(
                input.copySourceIfMatch
                    ? { CopySourceIfMatch: input.copySourceIfMatch }
                    : {}
            ),
            Key: input.destinationKey,
            ContentType: input.contentType,
            ContentDisposition: input.contentDisposition,
            CacheControl: input.cacheControl,
            Metadata: input.metadata,
            MetadataDirective: "REPLACE",
        }),
    );
}

export async function putObject(input: {
    bucket?: string;
    key: string;
    body: Uint8Array | ReadableStream<Uint8Array> | import("node:stream").Readable;
    contentType?: string;
    contentDisposition?: string;
    cacheControl?: string;
    ifNoneMatch?: boolean;
}): Promise<void> {
    const config = readConfig();
    const useConditionalWrite = Boolean(input.ifNoneMatch && getEnv().S3_CONDITIONAL_WRITE);
    try {
        await getInternalClient().send(
            new PutObjectCommand({
                Bucket: input.bucket ?? config.stagingBucket,
                Key: input.key,
                Body: input.body,
                ContentType: input.contentType,
                ContentDisposition: input.contentDisposition,
                CacheControl: input.cacheControl,
                ...(
                    useConditionalWrite
                        ? { IfNoneMatch: "*" }
                        : {}
                ),
            }),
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
        await getInternalClient().send(
            new HeadBucketCommand({ Bucket: bucket ?? config.bucket }),
            { abortSignal },
        );
        return true;
    } catch {
        return false;
    }
}

export async function listObjects(input: {
    bucket?: string;
    prefix: string;
    maxKeys?: number;
}): Promise<Array<{ key: string; lastModified: Date | null; size: number }>> {
    const config = readConfig();
    const result = await getInternalClient().send(
        new ListObjectsV2Command({
            Bucket: input.bucket ?? config.stagingBucket,
            Prefix: input.prefix,
            MaxKeys: input.maxKeys ?? 500,
        }),
    );
    return (
        result.Contents ?? []
    )
        .filter((item): item is typeof item & { Key: string } => Boolean(item.Key))
        .map((item) => (
            {
                key: item.Key,
                lastModified: item.LastModified ?? null,
                size: Number(item.Size ?? 0),
            }
        ));
}

export async function deleteObject(input: {
    bucket?: string;
    key: string;
}): Promise<void> {
    const config = readConfig();
    await getInternalClient().send(
        new DeleteObjectCommand({
            Bucket: input.bucket ?? config.stagingBucket,
            Key: input.key,
        }),
    );
}

function isNotFound(error: unknown): boolean {
    return (
        typeof error === "object" &&
        error !== null &&
        "$metadata" in error &&
        (
            error as { $metadata?: { httpStatusCode?: number } }
        ).$metadata?.httpStatusCode === 404
    );
}

function isPreconditionFailed(error: unknown): boolean {
    return (
        typeof error === "object" &&
        error !== null &&
        "$metadata" in error &&
        (
            error as { $metadata?: { httpStatusCode?: number } }
        ).$metadata?.httpStatusCode === 412
    );
}
