export function requireDemo() {
    const origin = process.env.APP_ORIGIN;
    if (!origin || !/^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}$/.test(origin)) {
        throw new Error("A loopback demo origin is required");
    }
    const { host, port } = new URL(origin);
    const db = new URL(process.env.DATABASE_URL ?? "about:blank");
    if (
        process.env.APIV3_DEMO !== "1"
        || process.env.TEST_DATABASE_URL
        || process.env.BETTER_AUTH_URL !== origin
        || process.env.REDIS_URL !== "redis://127.0.0.1:6379/0"
        || process.env.S3_ENDPOINT !== "http://127.0.0.1:8333"
        || process.env.S3_BUCKET !== "better-apiv3-demo"
        || db.protocol !== "postgresql:"
        || db.username !== "demo"
        || db.host !== "127.0.0.1:5432"
        || db.pathname !== "/better_apiv3_demo"
        || db.search
        || db.hash
    ) {
        throw new Error("Refusing to run outside the isolated demo");
    }
    return { origin, host, port: Number(port) };
}
