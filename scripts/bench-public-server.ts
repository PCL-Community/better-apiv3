import { createHash } from "node:crypto";
import cluster from "node:cluster";
import { createServer } from "node:http";
import { availableParallelism } from "node:os";

// Configure production-like benchmark environment before importing app modules.
(process.env as Record<string, string | undefined>).NODE_ENV = "production";
process.env.APP_ORIGIN ??= "http://127.0.0.1:3456";
process.env.BETTER_AUTH_URL ??= "http://127.0.0.1:3456";
process.env.BETTER_AUTH_SECRET ??= "bench-only-secret-value-at-least-32-bytes";
process.env.DATABASE_URL ??= "postgres://bench:bench@127.0.0.1:5432/bench";
process.env.REDIS_URL ??= "redis://127.0.0.1:6379";
process.env.S3_PUBLIC_BASE_URL ??= "https://cdn.bench.invalid";
process.env.GITHUB_CLIENT_ID ??= "bench-client-id";
process.env.GITHUB_CLIENT_SECRET ??= "bench-client-secret";

const PORT = Number(process.env.BENCH_PORT || 3456);
const WORKERS = Number(process.env.WEB_WORKERS || 1);
const PG_LATENCY_MS = Number(process.env.BENCH_PG_MS ?? 0.8);
const REDIS_LATENCY_MS = Number(process.env.BENCH_REDIS_MS ?? 0.2);

function delay(ms: number): Promise<void> {
    if (ms <= 0) {
        return Promise.resolve();
    }
    return new Promise((resolve) => setTimeout(resolve, ms));
}

// Realistic fixture matching tests/load/public-reads.js
const ORG_ID = "10000000-0000-4000-8000-000000000001";
const PROJECT_ID = "20000000-0000-4000-8000-000000000001";
const CHANNEL_ID = "30000000-0000-4000-8000-000000000001";
const RELEASE_ID = "40000000-0000-4000-8000-000000000001";
const ANN_ID = "50000000-0000-4000-8000-000000000001";

const indexObject = {
    orgId: ORG_ID,
    projectId: PROJECT_ID,
    project: "demo-project",
    channelId: CHANNEL_ID,
    channel: "stable",
    releaseId: RELEASE_ID,
    version: "2.15.0",
    versionCode: 2150,
    commit: "a".repeat(40),
    changes: "稳定性与性能改进",
    files: [
        {
            name: "demo-2.15.0-linux-x64.tar.gz",
            bytes: 18_452_112,
            sha256: "b".repeat(64),
            publish: true,
        },
        {
            name: "demo-2.15.0-darwin-arm64.zip",
            bytes: 21_903_488,
            sha256: "c".repeat(64),
            publish: true,
        },
    ],
    targets: [
        {
            platform: "linux",
            arch: "x64",
            packageFormat: "archive",
            format: "tar_gz",
            name: "demo-2.15.0-linux-x64.tar.gz",
            bytes: 18_452_112,
            sha256: "b".repeat(64),
            url: `https://cdn.bench.invalid/automation/${PROJECT_ID}/${"b".repeat(64)}/demo-2.15.0-linux-x64.tar.gz`,
        },
    ],
};
const INDEX_BYTES = JSON.stringify(indexObject);
const INDEX_SHA = createHash("sha256").update(INDEX_BYTES).digest("hex");

const headPayloadJson = JSON.stringify({
    orgId: ORG_ID,
    projectId: PROJECT_ID,
    project: "demo-project",
    channelId: CHANNEL_ID,
    channel: "stable",
    epoch: 1,
    policyVersion: 1,
    releaseId: RELEASE_ID,
    sequence: 42,
    operation: "publish",
    issuedAt: "2026-01-15T00:00:00.000Z",
    expiresAt: "2030-01-01T00:00:00.000Z",
    index: { bytes: Buffer.byteLength(INDEX_BYTES), sha256: INDEX_SHA },
});
const SIGNED_HEAD = {
    payloadType: "application/vnd.apiv3.channel-head.v1+json",
    payload: Buffer.from(headPayloadJson).toString("base64"),
    signatures: [
        { keyid: "1".repeat(64), sig: Buffer.alloc(64, 0x41).toString("base64") },
        { keyid: "2".repeat(64), sig: Buffer.alloc(64, 0x42).toString("base64") },
    ],
};
const DELEGATION_SHA = "d".repeat(64);
const NOW_DATE = new Date("2026-01-15T00:00:00.000Z");

class MockPgPool {
    private active = 0;
    private queue: Array<() => void> = [];
    readonly totalCount = 10;
    readonly idleCount = 10;
    readonly waitingCount = 0;

    constructor(private readonly max = 10) {}

    private async acquire(): Promise<void> {
        if (this.active < this.max) {
            this.active++;
            return;
        }
        await new Promise<void>((resolve) => this.queue.push(resolve));
    }

    private release(): void {
        const next = this.queue.shift();
        if (next) {
            next();
        } else {
            this.active--;
        }
    }

    async query(arg: string | { text: string; values?: unknown[]; rowMode?: string }) {
        const text = typeof arg === "string" ? arg : arg.text;
        const arrayMode = typeof arg !== "string" && arg.rowMode === "array";
        await this.acquire();
        try {
            await delay(PG_LATENCY_MS);
            if (text.trim() === "SELECT 1") {
                return { rows: [{ "?column?": 1 }], rowCount: 1 };
            }
            if (text.includes('"automation_channels"')) {
                return {
                    rows: [arrayMode ? [SIGNED_HEAD, DELEGATION_SHA] : { signed_head: SIGNED_HEAD, delegation_sha: DELEGATION_SHA }],
                    rowCount: 1,
                };
            }
            if (text.includes('"automation_plans"')) {
                return {
                    rows: [arrayMode ? [INDEX_BYTES] : { index_bytes: INDEX_BYTES }],
                    rowCount: 1,
                };
            }
            if (text.includes('"projects"') && text.includes('"organizations"')) {
                return {
                    rows: [
                        arrayMode
                            ? [PROJECT_ID, "zh-CN", ["zh-CN", "en-US"]]
                            : { id: PROJECT_ID, default_locale: "zh-CN", supported_locales: ["zh-CN", "en-US"] },
                    ],
                    rowCount: 1,
                };
            }
            if (text.includes("next_change_at")) {
                return { rows: [{ next_change_at: null }], rowCount: 1 };
            }
            if (text.includes('"announcement_translations"')) {
                const row = [
                    "60000000-0000-4000-8000-000000000001",
                    ANN_ID,
                    "zh-CN",
                    "重要版本更新通知",
                    "已修复若干已知问题并大幅提升启动与更新检查性能。",
                    [{ label: "查看详情", url: "https://example.invalid/changelog" }],
                    1,
                    NOW_DATE,
                    "owner",
                    NOW_DATE,
                    NOW_DATE,
                ];
                return { rows: [arrayMode ? row : {}], rowCount: 1 };
            }
            if (text.includes('"announcements"')) {
                const row = [
                    ANN_ID,
                    ORG_ID,
                    PROJECT_ID,
                    "published",
                    null,
                    null,
                    NOW_DATE,
                    true,
                    ["stable"],
                    [],
                    [],
                    1,
                    1,
                    "owner",
                    NOW_DATE,
                    NOW_DATE,
                ];
                return { rows: [arrayMode ? row : {}], rowCount: 1 };
            }
            return { rows: [], rowCount: 0 };
        } finally {
            this.release();
        }
    }

    on() {
        return this;
    }

    async end() {}
}

class MockRedis {
    private readonly kv = new Map<string, string>();
    private readonly counters = new Map<string, number>();

    async ping() {
        await delay(REDIS_LATENCY_MS);
        return "PONG";
    }

    async get(key: string) {
        await delay(REDIS_LATENCY_MS);
        return this.kv.get(key) ?? null;
    }

    async set(key: string, value: string) {
        await delay(REDIS_LATENCY_MS);
        this.kv.set(key, value);
        return "OK";
    }

    async incr(key: string) {
        await delay(REDIS_LATENCY_MS);
        const next = (this.counters.get(key) ?? 0) + 1;
        this.counters.set(key, next);
        return next;
    }

    async eval(_script: string, _numKeys: number, key: string) {
        await delay(REDIS_LATENCY_MS);
        const next = (this.counters.get(key) ?? 0) + 1;
        this.counters.set(key, next);
        return next;
    }

    pipeline() {
        const ops: Array<() => number> = [];
        const { counters } = this;
        const pipe = {
            incrby(key: string, delta: number) {
                ops.push(() => {
                    const next = (counters.get(key) ?? 0) + delta;
                    counters.set(key, next);
                    return next;
                });
                return pipe;
            },
            expire() {
                return pipe;
            },
            async exec() {
                await delay(REDIS_LATENCY_MS);
                return ops.map((fn) => [null, fn()]);
            },
        };
        return pipe;
    }

    once() {
        return this;
    }

    on() {
        return this;
    }

    async quit() {}
}

async function startWorker() {
    const configMod = await import("@/infrastructure/config");
    configMod.initializeConfig("web");
    // Match tests/load/README.md benchmark rate limit (350,000 req/min) & silent log I/O
    const cfg = configMod.getConfig() as {
        rateLimit: { enabled: boolean; public: number; adminWrite: number };
        logging: { level: string };
        concurrency: { public: number; admin: number; observeOnly: boolean };
    };
    cfg.rateLimit.public = 10_000_000;
    cfg.concurrency.public = 2048;
    cfg.logging.level = process.env.BENCH_LOG_LEVEL || "warn";

    const g = globalThis as typeof globalThis & {
        __betterWebPools?: Map<string, unknown>;
        __betterWebIsolation?: boolean;
        __betterApiv3Redis?: unknown;
    };
    const pool = new MockPgPool(10);
    g.__betterWebIsolation = true;
    g.__betterWebPools = new Map([
        ["ordinary", pool],
        ["public", pool],
        ["emergency", pool],
    ]);
    let pgCount = 0;
    let redisCount = 0;
    const origQuery = pool.query.bind(pool);
    pool.query = async (arg: Parameters<typeof pool.query>[0]) => {
        pgCount += 1;
        return origQuery(arg);
    };
    const redis = new MockRedis();
    const origGet = redis.get.bind(redis);
    redis.get = async (k: string) => {
        redisCount += 1;
        return origGet(k);
    };
    const origEval = redis.eval.bind(redis);
    redis.eval = async (s: string, n: number, k: string) => {
        redisCount += 1;
        return origEval(s, n, k);
    };
    const origPipe = redis.pipeline.bind(redis);
    redis.pipeline = () => {
        redisCount += 1;
        return origPipe();
    };
    g.__betterApiv3Redis = redis;

    const { createWebHandler } = await import("@/server/web-handler");
    const handler = createWebHandler(async (req, res) => {
        if (req.url === "/__bench/stats") {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ pgCount, redisCount }));
            return;
        }
        res.writeHead(404).end();
    });

    const server = createServer(
        {
            headersTimeout: 15000,
            keepAliveTimeout: 30000,
            maxHeaderSize: 32768,
        },
        handler,
    );
    server.maxConnections = 8192;
    server.listen(PORT, "127.0.0.1", () => {
        if (cluster.isPrimary) {
            process.stdout.write(JSON.stringify({ ready: true, port: PORT, indexSha: INDEX_SHA }) + "\n");
        } else {
            process.send?.({ ready: true, indexSha: INDEX_SHA });
        }
    });
}

if (WORKERS > 1 && cluster.isPrimary) {
    const count = Math.min(WORKERS, availableParallelism());
    let readyCount = 0;
    for (let i = 0; i < count; i++) {
        const w = cluster.fork();
        w.on("message", (msg: { ready?: boolean; indexSha?: string }) => {
            if (msg?.ready) {
                readyCount++;
                if (readyCount === count) {
                    process.stdout.write(
                        JSON.stringify({ ready: true, port: PORT, workers: count, indexSha: msg.indexSha }) + "\n",
                    );
                }
            }
        });
    }
    process.once("SIGTERM", () => {
        for (const w of Object.values(cluster.workers ?? {})) {
            w?.kill("SIGTERM");
        }
        process.exit(0);
    });
} else {
    void startWorker();
}
