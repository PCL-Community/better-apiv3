import { getPool } from "@/infrastructure/db";
import { getRedis } from "@/infrastructure/redis";
import { headBucket, isStorageConfigured } from "@/infrastructure/storage/s3";

export type ReadinessChecks = {
    postgres: "ok" | "error";
    redis: "ok" | "skipped" | "error";
    storage: "ok" | "skipped" | "error";
};

export type ReadinessResult = {
    status: "ready" | "degraded";
    checks: ReadinessChecks;
    httpStatus: 200 | 503;
    body: Buffer;
};

async function checkDependency(probe: () => Promise<boolean>): Promise<"ok" | "error"> {
    try {
        return (await probe()) ? "ok" : "error";
    } catch {
        return "error";
    }
}

function createPostgresProbe() {
    let pending: Promise<boolean> | undefined;
    return async () => {
        const probe = { text: "SELECT 1", query_timeout: 1_500 };
        pending ??= getPool()
            .query(probe)
            .then(() => true)
            .finally(() => {
                pending = undefined;
            });
        let timer: NodeJS.Timeout | undefined;
        const deadline = new Promise<boolean>((resolve) => {
            timer = setTimeout(() => resolve(false), 1_500);
        });
        try {
            return await Promise.race([pending, deadline]);
        } finally {
            clearTimeout(timer);
        }
    };
}

const probePostgres = createPostgresProbe();
let inflight: Promise<ReadinessChecks> | undefined;
let cachedChecks: { checks: ReadinessChecks; until: number } | undefined;
let cachedReadBody: { httpStatus: 200 | 503; body: Buffer; until: number } | undefined;
let cachedDeployBody: { httpStatus: 200 | 503; body: Buffer; until: number } | undefined;

async function probeAll(): Promise<ReadinessChecks> {
    const client = getRedis();
    const [postgres, redis, storage] = await Promise.all([
        checkDependency(probePostgres),
        client ? checkDependency(async () => (await client.ping()) === "PONG") : "skipped",
        isStorageConfigured()
            ? checkDependency(() => headBucket(undefined, AbortSignal.timeout(1_500)))
            : "skipped",
    ] as const);
    return { postgres, redis, storage };
}

export async function getReadinessChecks(): Promise<ReadinessChecks> {
    const now = Date.now();
    if (cachedChecks && now < cachedChecks.until) {
        return cachedChecks.checks;
    }
    return (inflight ??= probeAll()
        .then((value) => {
            if (process.env.NODE_ENV === "production") {
                cachedChecks = { checks: value, until: Date.now() + 250 };
            }
            return value;
        })
        .finally(() => {
            inflight = undefined;
        }));
}

export async function getReadinessResponse(
    scope: "read" | "deployment" = "read",
): Promise<ReadinessResult> {
    const now = Date.now();
    if (process.env.NODE_ENV === "production") {
        const cached = scope === "deployment" ? cachedDeployBody : cachedReadBody;
        if (cached && now < cached.until && cachedChecks) {
            return {
                status: cached.httpStatus === 200 ? "ready" : "degraded",
                checks: cachedChecks.checks,
                httpStatus: cached.httpStatus,
                body: cached.body,
            };
        }
    }
    const checks = await getReadinessChecks();
    const isReady =
        scope === "deployment"
            ? checks.postgres === "ok" && checks.redis === "ok" && checks.storage === "ok"
            : checks.postgres === "ok" && checks.storage !== "error";
    const status = isReady ? ("ready" as const) : ("degraded" as const);
    const httpStatus: 200 | 503 = isReady ? 200 : 503;
    const body = Buffer.from(
        JSON.stringify({
            status,
            checks,
            time: new Date().toISOString(),
        }),
    );
    if (process.env.NODE_ENV === "production") {
        const until = Date.now() + 250;
        if (scope === "deployment") {
            cachedDeployBody = { httpStatus, body, until };
        } else {
            cachedReadBody = { httpStatus, body, until };
        }
    }
    return { status, checks, httpStatus, body };
}
