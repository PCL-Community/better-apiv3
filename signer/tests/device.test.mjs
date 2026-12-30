import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import {
    chmodSync,
    closeSync,
    mkdtempSync,
    openSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { DeviceError, signWithHardware } from "../device.mjs";
import { HEAD as HEAD_TYPE, sha256 } from "../protocol.mjs";

const EXECUTABLE = fileURLToPath(new URL("../bin/pkcs11", import.meta.url));
const MOCK_LIB = fileURLToPath(
    new URL(
        process.platform === "darwin"
            ? "../bin/libpkcs11_mock.dylib"
            : "../bin/libpkcs11_mock.so",
        import.meta.url,
    ),
);

const ML = "ml-dsa-87";
const RSA = "rsa-4096-pss-sha512";
const HEAD = Buffer.from("DSSEv1 42 application/vnd.apiv3.channel-head.v1+json 2 {}");
const POLICY = Buffer.from("DSSEv1 44 application/vnd.apiv3.channel-policy.v1+json 2 {}");

function withTempDir(t) {
    const dir = mkdtempSync(join(tmpdir(), "apiv3-pkcs11-test-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
}

function runPkcs11(dir, testCase, algorithm, data, overrides = {}) {
    const pinPath = overrides.pinPath ?? join(dir, `pin-${testCase}-${algorithm}-${Math.random()}`);
    if (!overrides.skipPinCreate) {
        writeFileSync(pinPath, overrides.pinContent ?? "test-pin\n", { mode: 0o600 });
        if (testCase === "unsafe-pin") {
            chmodSync(pinPath, 0o644);
        }
    }
    const args = overrides.args ?? [
        algorithm,
        overrides.module ?? MOCK_LIB,
        overrides.serial ?? "DEMO",
        overrides.ckaIdHex ?? "04af",
        pinPath,
    ];
    const stdio = overrides.stdinFd !== undefined ? [overrides.stdinFd, "pipe", "pipe"] : "pipe";
    return spawnSync(EXECUTABLE, args, {
        input: overrides.stdinFd !== undefined ? undefined : data,
        stdio,
        env: { TEST_CASE: testCase },
        maxBuffer: 1024 * 1024,
    });
}

test("sparkle archive and feed use separate domains", (t) => {
    const dir = withTempDir(t);
    for (const [testCase, algorithm, data, size] of [
        ["archive", "sparkle-ed25519", Buffer.from("PK\x03\x04test"), 64],
        ["feed", "sparkle-ml-dsa-87", Buffer.from('<?xml version="1.0"?>'), 4627],
        ["feed", "sparkle-rsa-4096", Buffer.from('<?xml version="1.0"?>'), 512],
    ]) {
        const out = runPkcs11(dir, testCase, algorithm, data);
        assert.equal(out.status, 0, `${algorithm}: stderr=${out.stderr?.toString()}`);
        assert.deepEqual(out.stdout, Buffer.alloc(size, 1));
    }
});

test("ml-dsa-87 uses the original head and empty context", (t) => {
    const dir = withTempDir(t);
    const out = runPkcs11(dir, "success", ML, HEAD);
    assert.equal(out.status, 0, out.stderr?.toString());
    assert.deepEqual(out.stdout, Buffer.alloc(4627, 1));
});

test("rsa uses sha512 pss and 64 byte salt on policy bytes", (t) => {
    const dir = withTempDir(t);
    const out = runPkcs11(dir, "success", RSA, POLICY);
    assert.equal(out.status, 0, out.stderr?.toString());
    assert.deepEqual(out.stdout, Buffer.alloc(512, 1));
});

test("PKCS #11 v3.0 C_GetInterface discovery path works", (t) => {
    const dir = withTempDir(t);
    const out = runPkcs11(dir, "interface", ML, HEAD);
    assert.equal(out.status, 0, out.stderr?.toString());
    assert.deepEqual(out.stdout, Buffer.alloc(4627, 1));
});

test("hardware identity, attributes and session errors block output", (t) => {
    const dir = withTempDir(t);
    for (const testCase of [
        "duplicate-token",
        "software",
        "duplicate-key",
        "extractable",
        "missing-flag",
        "search-error",
        "short",
        "unsafe-pin",
        "login",
        "logout",
    ]) {
        const out = runPkcs11(dir, testCase, ML, HEAD);
        assert.equal(out.status, 1, `${testCase}: status=${out.status}`);
        assert.equal(out.stdout.length, 0, `${testCase}: stdout must be empty`);
        if (testCase === "login") {
            const stderr = out.stderr.toString();
            assert.match(stderr, /^\w+ failed: \w+$/m);
            assert.ok(stderr.includes("PinIncorrect"), `stderr=${stderr}`);
        }
    }
});

test("malformed frame never reaches the device", (t) => {
    const dir = withTempDir(t);
    const frame = Buffer.concat([HEAD, Buffer.from(" ")]);
    const out = runPkcs11(dir, "bad-frame", ML, frame);
    assert.equal(out.status, 1);
    assert.equal(out.stdout.length, 0);
});

test("large payloads work via both pipe streaming and regular-file mmap", (t) => {
    const dir = withTempDir(t);

    // 1. Large DSSE policy (> 64 KiB inline stack buffer) over pipe
    const body = Buffer.alloc(128 * 1024, 0x61);
    const policy = Buffer.concat([
        Buffer.from(`DSSEv1 44 application/vnd.apiv3.channel-policy.v1+json ${body.length} `),
        body,
    ]);
    const outPolicy = runPkcs11(dir, "large", RSA, policy);
    assert.equal(outPolicy.status, 0, outPolicy.stderr?.toString());
    assert.deepEqual(outPolicy.stdout, Buffer.alloc(512, 1));

    // 2. Large Sparkle XML feed (> 64 KiB) with in-place FeedRsa prefixing over pipe
    const xml = Buffer.concat([Buffer.from('<?xml version="1.0"?>'), Buffer.alloc(200 * 1024, 0x20)]);
    const outFeed = runPkcs11(dir, "large", "sparkle-rsa-4096", xml);
    assert.equal(outFeed.status, 0, outFeed.stderr?.toString());
    assert.deepEqual(outFeed.stdout, Buffer.alloc(512, 1));

    // 3. Large Sparkle ZIP archive (4 MiB) via regular-file stdin (triggers zero-copy mmap path)
    const zipPath = join(dir, "archive.zip");
    const zip = Buffer.alloc(4 * 1024 * 1024, 0x42);
    zip.write("PK\x03\x04", 0, "binary");
    writeFileSync(zipPath, zip);
    const fd = openSync(zipPath, "r");
    try {
        const outMmap = runPkcs11(dir, "large", "sparkle-ed25519", null, { stdinFd: fd });
        assert.equal(outMmap.status, 0, outMmap.stderr?.toString());
        assert.deepEqual(outMmap.stdout, Buffer.alloc(64, 1));
    } finally {
        closeSync(fd);
    }

    // 4. Oversized channel head (> 2048 bytes) rejected before touching device
    const bigHeadBody = Buffer.alloc(2100, 0x61);
    const bigHead = Buffer.concat([
        Buffer.from(`DSSEv1 42 application/vnd.apiv3.channel-head.v1+json ${bigHeadBody.length} `),
        bigHeadBody,
    ]);
    const outBigHead = runPkcs11(dir, "bad-frame", ML, bigHead);
    assert.equal(outBigHead.status, 1);
    assert.equal(outBigHead.stdout.length, 0);
});

test("invalid CLI arguments, uppercase hex and symlink PIN files are rejected", (t) => {
    const dir = withTempDir(t);
    const realPin = join(dir, "real-pin");
    const linkPin = join(dir, "link-pin");
    writeFileSync(realPin, "test-pin\n", { mode: 0o600 });
    symlinkSync(realPin, linkPin);

    assert.equal(
        runPkcs11(dir, "unsafe-pin", ML, HEAD, { pinPath: linkPin, skipPinCreate: true }).status,
        1,
    );
    assert.equal(runPkcs11(dir, "bad-frame", ML, HEAD, { ckaIdHex: "04AF" }).status, 1);
    assert.equal(runPkcs11(dir, "bad-frame", ML, HEAD, { ckaIdHex: "04a" }).status, 1);
    assert.equal(runPkcs11(dir, "bad-frame", ML, HEAD, { module: "relative.so" }).status, 1);
    assert.equal(runPkcs11(dir, "bad-frame", ML, HEAD, { args: [ML] }).status, 1);
    assert.equal(runPkcs11(dir, "unsafe-pin", ML, HEAD, { pinContent: "\n" }).status, 1);
});

test("device.mjs surfaces PKCS #11 failures as DeviceError with provider code", (t) => {
    const dir = withTempDir(t);
    const pinPath = join(dir, "pin");
    writeFileSync(pinPath, "test-pin\n", { mode: 0o600 });
    const pair = generateKeyPairSync("ml-dsa-87");
    const der = pair.publicKey.export({ type: "spki", format: "der" });
    const key = {
        keyid: sha256(der),
        algorithm: "ml-dsa-87",
        spkiBase64: der.toString("base64"),
    };
    // Because device.mjs passes env { PATH: "/usr/bin:/bin" }, mock runs in default "success" mode,
    // returning all-0x01 bytes which then fail local ML-DSA verification as expected.
    assert.throws(
        () =>
            signWithHardware(
                { module: MOCK_LIB, tokenSerial: "DEMO", ckaIdHex: "04af", pinFile: pinPath },
                key,
                HEAD_TYPE,
                Buffer.from("{}"),
            ),
        (err) => err instanceof DeviceError && err.message.includes("local verification"),
    );
});
