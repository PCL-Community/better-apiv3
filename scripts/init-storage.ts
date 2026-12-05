import { getEnv } from "@/infrastructure/env";
import {
    CreateBucketCommand,
    HeadBucketCommand,
    PutBucketCorsCommand,
    S3Client,
} from "@aws-sdk/client-s3";

async function main(): Promise<void> {
    const env = getEnv();
    if (
        !env.S3_ENDPOINT ||
        !env.S3_REGION ||
        !env.S3_BUCKET ||
        !env.S3_ACCESS_KEY_ID ||
        !env.S3_SECRET_ACCESS_KEY
    ) {
        throw new Error("S3 storage environment variables are incomplete");
    }
    const client = new S3Client({
        region: env.S3_REGION,
        endpoint: env.S3_ENDPOINT,
        forcePathStyle: env.S3_FORCE_PATH_STYLE ?? true,
        credentials: {
            accessKeyId: env.S3_ACCESS_KEY_ID,
            secretAccessKey: env.S3_SECRET_ACCESS_KEY,
        },
    });
    const buckets = new Set(
        [env.S3_BUCKET, env.S3_STAGING_BUCKET].filter(Boolean) as string[],
    );
    for (const bucket of buckets) {
        try {
            await client.send(new HeadBucketCommand({ Bucket: bucket }));
        } catch {
            await client.send(new CreateBucketCommand({ Bucket: bucket }));
            console.log(`created bucket ${bucket}`);
        }
    }
    const allowedOrigins = new Set([env.APP_ORIGIN]);
    if (env.NODE_ENV !== "production") {
        allowedOrigins.add("http://localhost:3000");
        allowedOrigins.add("http://localhost:3100");
    }
    for (const bucket of buckets) {
        try {
            await client.send(
                new PutBucketCorsCommand({
                    Bucket: bucket,
                    CORSConfiguration: {
                        CORSRules: [
                            {
                                AllowedOrigins: [...allowedOrigins],
                                AllowedMethods: ["GET", "HEAD", "PUT", "POST"],
                                AllowedHeaders: ["*"],
                                ExposeHeaders: ["ETag", "x-amz-version-id"],
                                MaxAgeSeconds: 3600,
                            },
                        ],
                    },
                }),
            );
            console.log(`configured CORS for ${bucket}`);
        } catch (error) {
            console.warn(
                `could not configure CORS for ${bucket}: ${error instanceof Error
                    ? error.message
                    : String(error)}`,
            );
        }
    }
}

main().catch((error) => {
    console.error(error);
    process.exit(1);
});
