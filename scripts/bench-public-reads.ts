import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { Agent, request } from "node:http";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { gunzipSync } from "node:zlib";

type EndpointKey = "ready" | "head" | "head_304" | "index" | "announcements";

type WorkerResult = {
    completed: number;
    failedChecks: number;
    errors: number;
    dropped: number;
    latencies: Record<EndpointKey, number[]>;
};

function sendOne(
    agent: Agent,
    port: number,
    path: string,
    extraHeaders: Record<string, string>,
): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer; ms: number }> {
    const t0 = performance.now();
    return new Promise((resolve, reject) => {
        const req = request(
            {
                host: "127.0.0.1",
                port,
                path,
                method: "GET",
                agent,
                headers: {
                    "accept-encoding": "gzip",
                    ...extraHeaders,
                },
            },
            (res) => {
                const chunks: Buffer[] = [];
                res.on("data", (chunk: Buffer) => chunks.push(chunk));
                res.on("end", () => {
                    resolve({
                        status: res.statusCode ?? 0,
                        headers: res.headers,
                        body: Buffer.concat(chunks),
                        ms: performance.now() - t0,
                    });
                });
            },
        );
        req.setTimeout(5000, () => {
            req.destroy(new Error("timeout"));
        });
        req.on("error", reject);
        req.end();
    });
}

function decodeBody(body: Buffer, headers: Record<string, string | string[] | undefined>): Buffer {
    return headers["content-encoding"] === "gzip" ? gunzipSync(body) : body;
}

if (!isMainThread) {
    const {
        port,
        indexSha,
        headEtag,
        ratePerSec,
        durationSec,
        maxInFlight,
    } = workerData as {
        port: number;
        indexSha: string;
        headEtag: string;
        ratePerSec: number;
        durationSec: number;
        maxInFlight: number;
    };

    const agent = new Agent({ keepAlive: true, maxSockets: Math.min(256, maxInFlight + 16) });
    const latencies: Record<EndpointKey, number[]> = {
        ready: [],
        head: [],
        head_304: [],
        index: [],
        announcements: [],
    };
    const endpoints: EndpointKey[] = ["ready", "head", "head_304", "index", "announcements"];
    const paths: Record<EndpointKey, string> = {
        ready: "/v3/ready",
        head: "/v3/demo-org/demo-project/channels/stable/head",
        head_304: "/v3/demo-org/demo-project/channels/stable/head",
        index: `/v3/demo-org/demo-project/indexes/${indexSha}.json`,
        announcements: "/v3/demo-org/demo-project/announcements?channel=stable&locale=zh-CN",
    };

    let inFlight = 0;
    let completed = 0;
    let failedChecks = 0;
    let errors = 0;
    let dropped = 0;
    let seq = 0;

    const totalScheduled = Math.round(ratePerSec * durationSec);
    const intervalMs = 1000 / ratePerSec;
    const startMs = performance.now();

    function fire(ep: EndpointKey) {
        inFlight++;
        const extra: Record<string, string> = ep === "head_304" ? { "if-none-match": headEtag } : {};
        sendOne(agent, port, paths[ep], extra)
            .then((res) => {
                latencies[ep].push(res.ms);
                let ok = false;
                if (ep === "ready") {
                    ok = res.status === 200;
                } else if (ep === "head") {
                    if (res.status === 200 && res.headers.etag) {
                        const json = JSON.parse(decodeBody(res.body, res.headers).toString("utf8"));
                        ok = Array.isArray(json.signatures) && json.signatures.length === 2;
                    }
                } else if (ep === "head_304") {
                    ok = res.status === 304 && res.body.length === 0;
                } else if (ep === "index") {
                    if (res.status === 200) {
                        const raw = decodeBody(res.body, res.headers);
                        ok = createHash("sha256").update(raw).digest("hex") === indexSha;
                    }
                } else if (ep === "announcements") {
                    if (res.status === 200 && res.headers.etag) {
                        const json = JSON.parse(decodeBody(res.body, res.headers).toString("utf8"));
                        ok = Array.isArray(json.items);
                    }
                }
                if (ok) {
                    completed++;
                } else {
                    failedChecks++;
                }
            })
            .catch(() => {
                errors++;
            })
            .finally(() => {
                inFlight--;
            });
    }

    const tick = setInterval(() => {
        const elapsed = performance.now() - startMs;
        const targetIssued = Math.min(totalScheduled, Math.floor(elapsed / intervalMs) + 1);
        while (seq < targetIssued) {
            const ep = endpoints[seq % endpoints.length]!;
            seq++;
            if (inFlight >= maxInFlight) {
                dropped++;
            } else {
                fire(ep);
            }
        }
        if (seq >= totalScheduled) {
            clearInterval(tick);
            const waitDone = setInterval(() => {
                if (inFlight === 0) {
                    clearInterval(waitDone);
                    agent.destroy();
                    parentPort?.postMessage({
                        completed,
                        failedChecks,
                        errors,
                        dropped,
                        latencies,
                    } satisfies WorkerResult);
                }
            }, 10);
        }
    }, 1);
} else {
    void main();
}

function percentile(values: number[], p: number): number {
    if (values.length === 0) {
        return 0;
    }
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))]!;
}

function median(values: number[]): number {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)]!;
}

async function runRound(
    port: number,
    indexSha: string,
    headEtag: string,
    targetRps: number,
    durationSec: number,
    clientWorkers: number,
    maxVUs: number,
) {
    const perWorkerRate = targetRps / clientWorkers;
    const perWorkerVUs = Math.max(10, Math.floor(maxVUs / clientWorkers));

    const results = await Promise.all(
        Array.from(
            { length: clientWorkers },
            () =>
                new Promise<WorkerResult>((resolve, reject) => {
                    const w = new Worker(new URL(import.meta.url), {
                        workerData: {
                            port,
                            indexSha,
                            headEtag,
                            ratePerSec: perWorkerRate,
                            durationSec,
                            maxInFlight: perWorkerVUs,
                        },
                    });
                    w.once("message", resolve);
                    w.once("error", reject);
                }),
        ),
    );

    const merged: Record<EndpointKey, number[]> = {
        ready: [],
        head: [],
        head_304: [],
        index: [],
        announcements: [],
    };
    let completed = 0;
    let failedChecks = 0;
    let errors = 0;
    let dropped = 0;

    for (const r of results) {
        completed += r.completed;
        failedChecks += r.failedChecks;
        errors += r.errors;
        dropped += r.dropped;
        for (const k of Object.keys(merged) as EndpointKey[]) {
            for (const v of r.latencies[k]) {
                merged[k].push(v);
            }
        }
    }

    const p95s = Object.fromEntries(
        (Object.keys(merged) as EndpointKey[]).map((k) => [k, percentile(merged[k], 0.95)]),
    ) as Record<EndpointKey, number>;
    const p99s = Object.fromEntries(
        (Object.keys(merged) as EndpointKey[]).map((k) => [k, percentile(merged[k], 0.99)]),
    ) as Record<EndpointKey, number>;

    const slowestP95 = Math.max(...Object.values(p95s));
    const slowestP99 = Math.max(...Object.values(p99s));
    const rps = completed / durationSec;
    const passed =
        slowestP95 < 150
        && slowestP99 < 300
        && failedChecks === 0
        && errors === 0
        && dropped === 0;

    return { rps, slowestP95, slowestP99, dropped, failedChecks, errors, passed, p95s, p99s };
}

async function main() {
    const targetRps = Number(process.env.TARGET_RPS || 4200);
    const durationSec = Number(process.env.DURATION_SEC || 15);
    const rounds = Number(process.env.ROUNDS || 3);
    const port = Number(process.env.BENCH_PORT || 3456);
    const serverWorkers = Number(process.env.WEB_WORKERS || 1);
    const clientWorkers = Number(process.env.CLIENT_WORKERS || 4);
    const maxVUs = Number(process.env.MAX_VUS || 300);

    const runner = process.env.SERVER_RUNNER || "./node_modules/.bin/tsx";
    const server = spawn(runner, ["scripts/bench-public-server.ts"], {
        env: { ...process.env, BENCH_PORT: String(port), WEB_WORKERS: String(serverWorkers) },
        stdio: ["ignore", "pipe", "pipe"],
    });

    const meta = await new Promise<{ port: number; indexSha: string }>((resolve, reject) => {
        let stderr = "";
        server.stderr.on("data", (d) => {
            stderr += d.toString();
        });
        server.once("exit", (code) => reject(new Error(`Server exited ${code}: ${stderr}`)));
        server.stdout.on("data", (d: Buffer) => {
            const line = d.toString().trim().split("\n").find((l: string) => l.startsWith("{"));
            if (line) {
                resolve(JSON.parse(line));
            }
        });
    });

    try {
        // Warmup + capture head ETag
        const agent = new Agent({ keepAlive: true });
        const headWarm = await sendOne(
            agent,
            meta.port,
            "/v3/demo-org/demo-project/channels/stable/head",
            {},
        );
        const headEtag = String(headWarm.headers.etag ?? "");
        if (headWarm.status !== 200 || !headEtag) {
            throw new Error(`Warmup failed: status=${headWarm.status} etag=${headEtag}`);
        }
        await sendOne(agent, meta.port, "/v3/ready", {});
        await sendOne(agent, meta.port, `/v3/demo-org/demo-project/indexes/${meta.indexSha}.json`, {});
        await sendOne(
            agent,
            meta.port,
            "/v3/demo-org/demo-project/announcements?channel=stable&locale=zh-CN",
            {},
        );
        agent.destroy();

        // Short 2s warmup wave
        await runRound(meta.port, meta.indexSha, headEtag, Math.min(1000, targetRps), 2, clientWorkers, maxVUs);

        const roundResults = [];
        for (let i = 1; i <= rounds; i++) {
            const r = await runRound(
                meta.port,
                meta.indexSha,
                headEtag,
                targetRps,
                durationSec,
                clientWorkers,
                maxVUs,
            );
            roundResults.push(r);
            console.log(
                `Round ${i}/${rounds}: success=${r.rps.toFixed(0)} req/s | slowest_p95=${r.slowestP95.toFixed(1)} ms | slowest_p99=${r.slowestP99.toFixed(1)} ms | dropped=${r.dropped} | errors=${r.errors + r.failedChecks} | ${r.passed ? "PASS" : "FAIL"}`,
            );
        }

        const passedCount = roundResults.filter((r) => r.passed).length;
        console.log("");
        console.log(`=== Summary (WEB_WORKERS=${serverWorkers}, target=${targetRps} req/s, ${durationSec}s x ${rounds} rounds median) ===`);
        console.log(
            `每秒成功: ${median(roundResults.map((r) => r.rps)).toFixed(0)} | 最慢 p95: ${median(roundResults.map((r) => r.slowestP95)).toFixed(1)} ms | 最慢 p99: ${median(roundResults.map((r) => r.slowestP99)).toFixed(1)} ms | 漏发数: ${median(roundResults.map((r) => r.dropped)).toFixed(0)} | 达标: ${passedCount} / ${rounds}`,
        );
        const last = roundResults[Math.floor(roundResults.length / 2)]!;
        console.log(
            "各接口 p95 (ms):",
            Object.entries(last.p95s)
                .map(([k, v]) => `${k}=${v.toFixed(1)}`)
                .join(", "),
        );
        if (serverWorkers === 1) {
            const statAgent = new Agent({ keepAlive: false });
            const statRes = await sendOne(statAgent, meta.port, "/__bench/stats", {});
            statAgent.destroy();
            if (statRes.status === 200) {
                const stats = JSON.parse(statRes.body.toString("utf8")) as {
                    pgCount: number;
                    redisCount: number;
                };
                console.log(
                    `总后端调用 (全部轮次+预热): PostgreSQL=${stats.pgCount} 次 | Redis=${stats.redisCount} 次`,
                );
            }
        }
    } finally {
        server.kill("SIGTERM");
    }
}
