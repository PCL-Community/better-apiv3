import { createHash } from "node:crypto";
import { Agent, get, type IncomingHttpHeaders } from "node:http";
import { createHistogram, performance, type RecordableHistogram } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";
import { gunzipSync } from "node:zlib";

type Head = {
    operation: "publish" | "pause";
    sequence: number;
    index: { sha256: string; bytes: number };
};

type Reply = { body: Buffer; headers: IncomingHttpHeaders };

const port = Number(process.argv[2]);

if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error("Pass the isolated loopback server port");
}

const agent = new Agent({ keepAlive: true, maxSockets: 300 });
const start = performance.now();
const histograms = new Map<string, RecordableHistogram>();
const failures = new Map<string, number>();
const counts = new Map<string, number>();
const base = "/v3/test/desktop";
const operations = new Map<string, number>();
const participants = new Set<number>();
const head = `${base}/channels/stable/head`;

async function read(
    route: string,
    path: string,
    validate: (data: Buffer, headers: IncomingHttpHeaders, status: number) => boolean,
    tag?: string,
) {
    const before = performance.now();
    let status = 0;

    try {
        const { body, headers } = await new Promise<Reply>((resolve, reject) => {
            const request = get(
                {
                    hostname: "127.0.0.1",
                    port,
                    path,
                    agent,
                    headers: {
                        "Accept-Encoding": "gzip",
                        ...(tag ? { "If-None-Match": tag } : {}),
                    },
                },
                (response) => {
                    status = response.statusCode ?? 0;
                    const chunks: Buffer[] = [];
                    response.on("data", (chunk) => chunks.push(chunk));
                    response.on("end", () =>
                        resolve({ body: Buffer.concat(chunks), headers: response.headers }),
                    );
                    response.on("error", reject);
                },
            );

            request.setTimeout(5000, () => request.destroy(new Error("timeout")));
            request.on("error", reject);
        });

        const data = headers["content-encoding"] === "gzip" ? gunzipSync(body) : body;

        if (status !== 200 && !(tag && status === 304)) {
            throw new Error(JSON.parse(data.toString("utf8")).code ?? "status");
        }

        if (!validate(data, headers, status)) {
            throw new Error("unexpected response");
        }

        return { data, headers };
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const key = `${route} ${status} ${message.slice(0, 80)}`;
        failures.set(key, (failures.get(key) ?? 0) + 1);
    } finally {
        const hist = histograms.get(route) ?? createHistogram();
        hist.record(Math.max(1, Math.round((performance.now() - before) * 1000)));
        histograms.set(route, hist);

        const key = `${route} ${status}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
    }
}

function users(t: number) {
    if (t < 6) {
        return 5 + (25 * t) / 6;
    }

    if (t < 10) {
        return 30 + (270 * (t - 6)) / 4;
    }

    if (t < 30) {
        return 300;
    }

    if (t < 33) {
        return 300 - (290 * (t - 30)) / 3;
    }

    if (t < 41) {
        return 10;
    }

    return 10 - 5 * (t - 41);
}

function parseHead(data: Buffer) {
    const { signatures, payload } = JSON.parse(data.toString("utf8"));

    if (signatures?.length !== 2) {
        throw new Error("missing signatures");
    }

    const head: Head = JSON.parse(Buffer.from(payload, "base64").toString("utf8"));

    if (
        head.operation !== (head.sequence === 1 ? "publish" : "pause")
        || ![1, 2].includes(head.sequence)
    ) {
        throw new Error("unexpected channel transition");
    }

    operations.set(head.operation, (operations.get(head.operation) ?? 0) + 1);
    return head;
}

async function client(id: number) {
    let latest = 0;

    function observe(data: Buffer) {
        const current = parseHead(data);

        if (current.sequence < latest) {
            throw new Error("regressed sequence");
        }

        latest = current.sequence;
        return current;
    }

    for (;;) {
        const elapsed = (performance.now() - start) / 1000;

        if (elapsed >= 43) {
            return;
        }

        if (id >= users(elapsed)) {
            await sleep(80);
            continue;
        }

        await read(
            "ready",
            "/v3/ready",
            (data) => JSON.parse(data.toString("utf8")).status === "ready",
        );

        const seen: { current?: Head } = {};

        const result = await read("head", head, (data, headers) => {
            seen.current = observe(data);
            return Boolean(headers.etag);
        });

        if (result) {
            if (!participants.has(id)) {
                participants.add(id);

                if (participants.size === 300) {
                    console.log("loaded");
                }
            }

            await read(
                "conditional",
                head,
                (data, headers, status) => {
                    if (status === 304) {
                        return !data.length && headers.etag === result.headers.etag;
                    }

                    const previous = latest;
                    seen.current = observe(data);
                    return seen.current.sequence > previous && headers.etag !== result.headers.etag;
                },
                result.headers.etag,
            );
        }

        if (seen.current?.operation === "publish") {
            const { index } = seen.current;

            await read(
                "index",
                `${base}/indexes/${index.sha256}.json`,
                (data) =>
                    data.length === index.bytes
                    && createHash("sha256").update(data).digest("hex") === index.sha256,
            );
        }

        await read(
            "announcements",
            `${base}/announcements?channel=stable&locale=zh-CN`,
            (data, headers) =>
                Boolean(headers.etag) && Array.isArray(JSON.parse(data.toString("utf8")).items),
        );

        await sleep(200);
    }
}

await Promise.all(Array.from({ length: 300 }, (_, i) => client(i)));
agent.destroy();

const metrics = Object.fromEntries(
    Array.from(
        histograms,
        ([route, hist]) =>
            [
                route,
                {
                    count: hist.count,
                    p95: hist.percentile(95) / 1000,
                    p99: hist.percentile(99) / 1000,
                    max: hist.max / 1000,
                },
            ] as const,
    ),
);

console.log(
    JSON.stringify({
        metrics,
        statuses: Object.fromEntries(counts),
        clients: participants.size,
        operations: Object.fromEntries(operations),
        failures: Object.fromEntries(failures),
    }),
);

if (
    failures.size
    || histograms.size !== 5
    || participants.size !== 300
    || !operations.get("pause")
    || !operations.get("publish")
    || Object.entries(metrics).some(([key, h]) =>
        key === "ready" ? h.p95 >= 100 : h.p95 >= 150 || h.p99 >= 300,
    )
) {
    process.exitCode = 1;
}
