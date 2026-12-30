import { spawn, spawnSync } from "node:child_process";
import { closeSync, createReadStream, mkdtempSync, openSync, rmSync, statSync, writeFileSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const SIGNER_DIR = fileURLToPath(new URL("..", import.meta.url));
const BIN = fileURLToPath(new URL("../bin/pkcs11", import.meta.url));
const MOCK = fileURLToPath(
    new URL(
        process.platform === "darwin"
            ? "../bin/libpkcs11_mock.dylib"
            : "../bin/libpkcs11_mock.so",
        import.meta.url,
    ),
);

function stats(samplesNs) {
    const sorted = [...samplesNs].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const n = sorted.length;
    const sum = sorted.reduce((acc, v) => acc + v, 0n);
    const pct = (p) => Number(sorted[Math.min(n - 1, Math.floor((n - 1) * p))]) / 1e6;
    const meanMs = Number(sum) / n / 1e6;
    const minMs = Number(sorted[0]) / 1e6;
    const maxMs = Number(sorted[n - 1]) / 1e6;
    return {
        n,
        minMs,
        p50Ms: pct(0.5),
        p95Ms: pct(0.95),
        p99Ms: pct(0.99),
        maxMs,
        meanMs,
        opsPerSec: 1000 / meanMs,
    };
}

function fmt(x, digits = 3) {
    return x.toFixed(digits);
}

function benchSync(label, warmup, iterations, fn, bytesPerOp = 0) {
    for (let i = 0; i < warmup; i++) {
        fn();
    }
    const samples = [];
    for (let i = 0; i < iterations; i++) {
        const t0 = process.hrtime.bigint();
        fn();
        samples.push(process.hrtime.bigint() - t0);
    }
    const s = stats(samples);
    const throughput =
        bytesPerOp > 0 ? `${fmt((bytesPerOp / (1024 * 1024)) / (s.meanMs / 1000), 1)} MiB/s` : "-";
    return { label, ...s, throughput };
}

async function benchAsync(label, warmup, iterations, fn, bytesPerOp = 0) {
    for (let i = 0; i < warmup; i++) {
        await fn();
    }
    const samples = [];
    for (let i = 0; i < iterations; i++) {
        const t0 = process.hrtime.bigint();
        await fn();
        samples.push(process.hrtime.bigint() - t0);
    }
    const s = stats(samples);
    const throughput =
        bytesPerOp > 0 ? `${fmt((bytesPerOp / (1024 * 1024)) / (s.meanMs / 1000), 1)} MiB/s` : "-";
    return { label, ...s, throughput };
}

function runPipeSync(algorithm, payload, testCase = "bench") {
    const res = spawnSync(BIN, [algorithm, MOCK, "DEMO", "04af", pinPath], {
        input: payload,
        env: { TEST_CASE: testCase },
        maxBuffer: 16384,
    });
    if (testCase === "bad-frame") {
        if (res.status !== 1) {
            throw new Error(`Expected exit 1, got ${res.status}`);
        }
        return;
    }
    if (res.status !== 0) {
        throw new Error(`${algorithm} failed (status=${res.status}): ${res.stderr?.toString()}`);
    }
}

function runMmapFileSync(algorithm, filePath, testCase = "bench") {
    const fd = openSync(filePath, "r");
    try {
        const res = spawnSync(BIN, [algorithm, MOCK, "DEMO", "04af", pinPath], {
            stdio: [fd, "pipe", "pipe"],
            env: { TEST_CASE: testCase },
            maxBuffer: 16384,
        });
        if (res.status !== 0) {
            throw new Error(`${algorithm} failed (status=${res.status}): ${res.stderr?.toString()}`);
        }
    } finally {
        closeSync(fd);
    }
}

async function runStreamPipeAsync(algorithm, filePath, testCase = "bench") {
    const child = spawn(BIN, [algorithm, MOCK, "DEMO", "04af", pinPath], {
        stdio: ["pipe", "pipe", "ignore"],
        env: { TEST_CASE: testCase },
    });
    const done = new Promise((resolve, reject) => {
        child.on("error", reject);
        child.stdout.resume();
        child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`exit ${code}`))));
    });
    await Promise.all([done, pipeline(createReadStream(filePath), child.stdin)]);
}

function runParallel(algorithm, payload, concurrency, totalOps) {
    return new Promise((resolve, reject) => {
        let started = 0;
        let finished = 0;
        const t0 = process.hrtime.bigint();
        function next() {
            while (started < totalOps && started - finished < concurrency) {
                started++;
                const child = spawn(BIN, [algorithm, MOCK, "DEMO", "04af", pinPath], {
                    stdio: ["pipe", "pipe", "ignore"],
                    env: { TEST_CASE: "bench" },
                });
                child.stdout.resume();
                child.on("error", reject);
                child.on("close", (code) => {
                    if (code !== 0) {
                        reject(new Error(`parallel exit ${code}`));
                        return;
                    }
                    finished++;
                    if (finished === totalOps) {
                        const elapsedSec = Number(process.hrtime.bigint() - t0) / 1e9;
                        resolve({ totalOps, concurrency, elapsedSec, opsPerSec: totalOps / elapsedSec });
                    } else {
                        next();
                    }
                });
                child.stdin.end(payload);
            }
        }
        next();
    });
}

function measurePeakRssKb(algorithm, stdinSpec, testCase = "bench") {
    const isMac = process.platform === "darwin";
    const timeArgs = isMac
        ? ["-l", BIN, algorithm, MOCK, "DEMO", "04af", pinPath]
        : ["-v", BIN, algorithm, MOCK, "DEMO", "04af", pinPath];
    let fd = null;
    let opts;
    if (typeof stdinSpec === "string") {
        fd = openSync(stdinSpec, "r");
        opts = { stdio: [fd, "pipe", "pipe"], env: { TEST_CASE: testCase }, maxBuffer: 65536 };
    } else {
        opts = { input: stdinSpec, env: { TEST_CASE: testCase }, maxBuffer: 65536 };
    }
    try {
        const res = spawnSync("/usr/bin/time", timeArgs, opts);
        const stderr = res.stderr?.toString() ?? "";
        if (isMac) {
            const m = /(\d+)\s+maximum resident set size/.exec(stderr);
            return m ? Math.round(Number(m[1]) / 1024) : null;
        }
        const m = /Maximum resident set size \(kbytes\):\s*(\d+)/.exec(stderr);
        return m ? Number(m[1]) : null;
    } finally {
        if (fd !== null) {
            closeSync(fd);
        }
    }
}

const workDir = mkdtempSync(join(tmpdir(), "apiv3-pkcs11-bench-"));
const pinPath = join(workDir, "pin");
writeFileSync(pinPath, "test-pin\n", { mode: 0o600 });

try {
    // Clean build timing
    const tBuild0 = process.hrtime.bigint();
    const buildRes = spawnSync("make", ["-C", SIGNER_DIR, "clean", "build", "mock"], {
        stdio: "pipe",
    });
    if (buildRes.status !== 0) {
        throw new Error(`Build failed: ${buildRes.stderr?.toString()}`);
    }
    const buildMs = Number(process.hrtime.bigint() - tBuild0) / 1e6;
    const binSize = statSync(BIN).size;

    // Payloads
    const headBody = Buffer.alloc(200, 0x7b);
    const headPayload = Buffer.concat([
        Buffer.from(`DSSEv1 42 application/vnd.apiv3.channel-head.v1+json ${headBody.length} `),
        headBody,
    ]);

    const policy60kBody = Buffer.alloc(60 * 1024, 0x61);
    const policy60k = Buffer.concat([
        Buffer.from(`DSSEv1 44 application/vnd.apiv3.channel-policy.v1+json ${policy60kBody.length} `),
        policy60kBody,
    ]);

    const policy1mBody = Buffer.alloc(1024 * 1024 - 128, 0x61);
    const policy1m = Buffer.concat([
        Buffer.from(`DSSEv1 44 application/vnd.apiv3.channel-policy.v1+json ${policy1mBody.length} `),
        policy1mBody,
    ]);

    const feed2m = Buffer.concat([
        Buffer.from('<?xml version="1.0"?>'),
        Buffer.alloc(2 * 1024 * 1024 - 21, 0x20),
    ]);

    const archive64mPath = join(workDir, "archive-64m.zip");
    const archive64m = Buffer.alloc(64 * 1024 * 1024, 0x5a);
    archive64m.write("PK\x03\x04", 0, "binary");
    writeFileSync(archive64mPath, archive64m);

    const badHead = Buffer.concat([headPayload, Buffer.from(" ")]);

    const results = [
        benchSync("ml-dsa-87 Head (256B, stack zero-alloc)", 10, 200, () =>
            runPipeSync("ml-dsa-87", headPayload),
        ),
        benchSync(
            "rsa-4096 Policy (60 KiB, stack inline)",
            10,
            200,
            () => runPipeSync("rsa-4096-pss-sha512", policy60k),
            policy60k.length,
        ),
        benchSync(
            "rsa-4096 Policy (1 MiB, pipe heap)",
            5,
            100,
            () => runPipeSync("rsa-4096-pss-sha512", policy1m),
            policy1m.length,
        ),
        benchSync(
            "sparkle-rsa-4096 Feed (2 MiB, in-place prefix)",
            5,
            100,
            () => runPipeSync("sparkle-rsa-4096", feed2m),
            feed2m.length,
        ),
        await benchAsync(
            "sparkle-ed25519 Archive (64 MiB, legacy pipe)",
            2,
            15,
            () => runStreamPipeAsync("sparkle-ed25519", archive64mPath),
            archive64m.length,
        ),
        benchSync(
            "sparkle-ed25519 Archive (64 MiB, zero-copy mmap)",
            3,
            30,
            () => runMmapFileSync("sparkle-ed25519", archive64mPath),
            archive64m.length,
        ),
        benchSync("Fast-fail malformed frame (pre-dlopen)", 10, 200, () =>
            runPipeSync("ml-dsa-87", badHead, "bad-frame"),
        ),
    ];

    const workers = Math.min(8, Math.max(2, cpus().length));
    const parallel = await runParallel("ml-dsa-87", headPayload, workers, 400);

    const rssHeadKb = measurePeakRssKb("ml-dsa-87", headPayload);
    const rss64mMmapKb = measurePeakRssKb("sparkle-ed25519", archive64mPath);

    console.log("=== C11 pkcs11 Performance Benchmark ===");
    console.log(`Platform: ${process.platform} ${process.arch} (${cpus().length} CPUs, Node ${process.version})`);
    console.log(`Clean C11 LTO build time: ${fmt(buildMs, 1)} ms | Stripped binary size: ${(binSize / 1024).toFixed(1)} KiB (${binSize} B)`);
    console.log(`Peak RSS: Head signing = ${rssHeadKb ?? "?"} KiB | 64 MiB archive (mmap) = ${rss64mMmapKb ?? "?"} KiB`);
    console.log("");
    console.log(
        [
            "Scenario".padEnd(50),
            "min(ms)".padStart(9),
            "p50(ms)".padStart(9),
            "p95(ms)".padStart(9),
            "p99(ms)".padStart(9),
            "ops/s".padStart(9),
            "Throughput".padStart(14),
        ].join(" | "),
    );
    console.log("-".repeat(126));
    for (const r of results) {
        console.log(
            [
                r.label.padEnd(50),
                fmt(r.minMs).padStart(9),
                fmt(r.p50Ms).padStart(9),
                fmt(r.p95Ms).padStart(9),
                fmt(r.p99Ms).padStart(9),
                fmt(r.opsPerSec, 1).padStart(9),
                r.throughput.padStart(14),
            ].join(" | "),
        );
    }
    const pipeRow = results[4];
    const mmapRow = results[5];
    console.log("");
    console.log(
        `Zero-copy mmap speedup on 64 MiB archive: ${fmt(pipeRow.meanMs / mmapRow.meanMs, 1)}x faster (${fmt(pipeRow.meanMs, 2)} ms -> ${fmt(mmapRow.meanMs, 2)} ms)`,
    );
    console.log(
        `Parallel throughput (${parallel.concurrency} concurrent workers, ${parallel.totalOps} signs): ${fmt(parallel.opsPerSec, 1)} signs/s (${fmt(parallel.elapsedSec * 1000, 1)} ms total)`,
    );
} finally {
    rmSync(workDir, { recursive: true, force: true });
}
