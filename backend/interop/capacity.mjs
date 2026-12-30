import { createHash } from "node:crypto";
import { Agent, get } from "node:http";
import { createHistogram, performance } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";
import { gunzipSync } from "node:zlib";

const port = Number(process.argv[2]);

if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error("Pass the isolated loopback server port");
}

const agent = new Agent({ keepAlive: true, maxSockets: 300 });
const start = performance.now();
const histograms = new Map();
const failures = new Map();
const counts = new Map();
const base = "/v3/test/desktop";
const operations = new Map();
const participants = new Set();
const head = `${base}/channels/stable/head`;

async function read(route, path, validate, tag) {
    const before = performance.now();
    let status = 0;

    try {
        const { body, headers } = await new Promise((resolve, reject) => {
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
                    status = response.statusCode;
                    const chunks = [];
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
            throw new Error(JSON.parse(data).code ?? "status");
        }

        if (!validate(data, headers, status)) {
            throw new Error("unexpected response");
        }

        return { data, headers };
    } catch (error) {
        const key = `${route} ${status} ${error.message.slice(0, 80)}`;
        failures.set(key, (failures.get(key) ?? 0) + 1);
    } finally {
        const hist = histograms.get(route) ?? createHistogram();
        hist.record(Math.max(1, Math.round((performance.now() - before) * 1000)));
        histograms.set(route, hist);

        const key = `${route} ${status}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
    }
}

function users(t) {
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

function parseHead(data) {
    const { signatures, payload } = JSON.parse(data);

    if (signatures?.length !== 2) {
        throw new Error("missing signatures");
    }

    const head = JSON.parse(Buffer.from(payload, "base64"));

    if (
        head.operation !== (head.sequence === 1 ? "publish" : "pause")
        || ![1, 2].includes(head.sequence)
    ) {
        throw new Error("unexpected channel transition");
    }

    operations.set(head.operation, (operations.get(head.operation) ?? 0) + 1);
    return head;
}

async function client(id) {
    let latest = 0;

    function observe(data) {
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

        await read("ready", "/v3/ready", (data) => JSON.parse(data).status === "ready");

        let current;
        const result = await read("head", head, (data, headers) => {
            current = observe(data);
            return headers.etag;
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
                    current = observe(data);
                    return current.sequence > previous && headers.etag !== result.headers.etag;
                },
                result.headers.etag,
            );
        }

        if (current?.operation === "publish") {
            const { index } = current;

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
            (data, headers) => headers.etag && Array.isArray(JSON.parse(data).items),
        );

        await sleep(200);
    }
}

await Promise.all(Array.from({ length: 300 }, (_, i) => client(i)));
agent.destroy();

const metrics = Object.fromEntries(
    Array.from(histograms, ([route, hist]) => [
        route,
        {
            count: hist.count,
            p95: hist.percentile(95) / 1000,
            p99: hist.percentile(99) / 1000,
            max: hist.max / 1000,
        },
    ]),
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
