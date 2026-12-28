import assert from "node:assert/strict";
import { constants, generateKeyPairSync, sign } from "node:crypto";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { configure, delegationCache, HOUR, loadConfig } from "../config.mjs";
import { checkEvidence, verifyBuild } from "../github.mjs";
import { initializeLedger, Ledger } from "../ledger.mjs";
import { authorizePackage } from "../package-server.mjs";
import { HEAD, json, pae, POLICY, Rejected, sha256, verifyEnvelope } from "../protocol.mjs";
import { checkPackage } from "../repositories.mjs";
import { rootCommand } from "../root.mjs";
import { validate } from "../validate.mjs";

const now = Date.parse("2026-02-02T02:00:00Z");
const iso = (ms) => new Date(ms).toISOString();
const raw = (x) => Buffer.from(JSON.stringify(x));
const encode = (x) => raw(x).toString("base64url");
const spki = (k) => k.publicKey.export({ type: "spki", format: "der" });
const approver = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const oidc = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwks = { keys: [{ kid: "test", ...oidc.publicKey.export({ format: "jwk" }) }] };
const scope = {
    orgId: "10000000-0000-4000-8000-000000000001",
    projectId: "20000000-0000-4000-8000-000000000001",
    project: "test",
    channelId: "30000000-0000-4000-8000-000000000001",
    channel: "preview",
};
const series = { ...scope, epoch: 1, policyVersion: 1 };
const target = { platform: "linux", arch: "x64", packageFormat: "archive" };
const format = { ...target, format: "tar_gz" };
const base = "https://example.invalid/cdn/";
const workflow = Buffer.from("name: workflow\n");
const artifact = Buffer.from("test bytes");
const file = {
    name: "test.tar.gz",
    bytes: artifact.length,
    sha256: sha256(artifact),
    publish: false,
};
const metadata = { ...file, target: format };
const id = "40000000-0000-4000-8000-000000000001";
const commit = "a".repeat(40);
const repository = "example/project";
const approval = {
    ...series,
    id,
    repositoryId: 234,
    repository,
    ref: "main",
    workflow: "build.yml",
    commit,
    version: "1.0.0",
    versionCode: 1,
    changes: "试验",
    mode: "manual",
    publishGithub: false,
    targets: [target],
    issuedAt: iso(now - HOUR),
    expiresAt: iso(now + HOUR),
};
const url = `${base}automation/${scope.projectId}/${file.sha256}/${file.name}`;
const index = {
    ...scope,
    releaseId: id,
    repositoryId: 234,
    commit,
    version: approval.version,
    versionCode: approval.versionCode,
    changes: approval.changes,
    files: [file],
    targets: [{ ...format, name: file.name, bytes: file.bytes, sha256: file.sha256, url }],
};
const head = {
    ...series,
    releaseId: id,
    sequence: 10,
    operation: "publish",
    issuedAt: iso(now),
    expiresAt: iso(now + 168 * HOUR),
};
const run = {
    id: 456,
    run_attempt: 1,
    head_sha: commit,
    head_branch: "main",
    path: ".github/workflows/build.yml",
    status: "completed",
    conclusion: "success",
    repository: { id: 234, full_name: repository, owner: { id: 2 } },
    event: "workflow_dispatch",
    run_started_at: iso(now - HOUR / 2),
    updated_at: iso(now - 60_000),
};

function keys() {
    return [
        generateKeyPairSync("ml-dsa-87"),
        generateKeyPairSync("rsa", { modulusLength: 4096 }),
    ].map((pair, i) => ({
        key: {
            keyid: sha256(spki(pair)),
            spkiBase64: spki(pair).toString("base64"),
            algorithm: i ? "rsa-4096-pss-sha512" : "ml-dsa-87",
        },
        signature(type, bytes) {
            const message = pae(type, bytes);
            const sig = i
                ? sign("sha512", message, {
                      key: pair.privateKey,
                      padding: constants.RSA_PKCS1_PSS_PADDING,
                      saltLength: 64,
                  })
                : sign(null, message, pair.privateKey);
            return { keyid: this.key.keyid, sig: sig.toString("base64") };
        },
    }));
}

const roots = keys();
const channel = keys();
const trusted = roots.map((k) => k.key);
const policy = {
    version: 1,
    expiresAt: iso(now + HOUR * 1000),
    policies: [{ ...series, payloadType: HEAD, keys: channel.map((k) => k.key) }],
};
const delegation = {
    payloadType: POLICY,
    payload: raw(policy).toString("base64"),
    signatures: roots.map((k) => k.signature(POLICY, raw(policy))),
};
const options = {
    base: "https://example.invalid/api/v3/automation",
    apiTokenFile: "/test/api",
    githubTokenFile: "/test/github",
    stateFile: "/test/db",
    rootsFile: "/test/roots",
    delegationFile: "/test/delegation",
    keyid: channel[0].key.keyid,
    scope: series,
    repository,
    repositoryId: 234,
    repositoryOwnerId: 2,
    ref: "main",
    workflow: "build.yml",
    workflowSha256: sha256(workflow),
    reusableWorkflows: [],
    targets: [format],
    downloadPrefixes: [base],
    approvalKeys: [spki(approver).toString("base64")],
    schedule: null,
    publishGithub: false,
    device: { module: "/test/pkcs.so", pinFile: "/test/pin", tokenSerial: "TEST", ckaIdHex: "01" },
};
const config = configure(options, trusted, { roots: trusted, delegation }, now);
const schedule = {
    versionFile: "build/version.json",
    basePointer: "/ver~1sion/~0base",
    codePointer: "/ver~1sion/code",
    suffix: "nightly",
};
const scheduled = configure(
    { ...options, approvalKeys: [], schedule },
    trusted,
    { roots: trusted, delegation },
    now,
);

function token(aud, overrides) {
    const time = (now - 15 * 60_000) / 1000;
    const claims = {
        iss: "https://token.actions.githubusercontent.com",
        aud,
        repository,
        repository_owner_id: "2",
        repository_id: "234",
        sha: commit,
        ref: "refs/heads/main",
        run_id: "456",
        run_attempt: "1",
        event_name: "workflow_dispatch",
        workflow_ref: `${repository}/${run.path}@refs/heads/main`,
        workflow_sha: commit,
        iat: time,
        nbf: time - 5,
        exp: time + 300,
        jti: "first",
        ref_protected: "true",
        ...overrides,
    };
    const input = `${encode({ kid: "test", alg: "RS256" })}.${encode(claims)}`;
    return `${input}.${sign("sha256", Buffer.from(input), oidc.privateKey).toString("base64url")}`;
}

function task({ plan = approval, header = head, manifest = index, meta = metadata, claims } = {}) {
    const { id } = plan;
    const auth = sha256(raw(plan));
    const payload = {
        ...header,
        authorizationSha256: auth,
        index: { bytes: raw(manifest).length, sha256: sha256(raw(manifest)) },
    };
    const aud = ["apiv3", "v1", id, auth, sha256(raw(meta))].join(":");
    const manual = plan.mode === "manual";
    return {
        id,
        runId: run.id,
        runAttempt: 1,
        approval: encode(plan),
        head: encode(payload),
        index: encode(manifest),
        approvalKey: manual ? options.approvalKeys[0] : null,
        approvalSig: manual
            ? sign("sha256", raw(plan), {
                  key: approver.privateKey,
                  dsaEncoding: "ieee-p1363",
              }).toString("base64")
            : null,
        evidence: [{ token: token(aud, claims), metadata: encode(meta) }],
    };
}

test("only a current run in an approved plan can request a package signature", () => {
    const plan = { ...approval, repositories: ["rpm"] };
    const request = task({ plan });
    const m = {
        kind: "rpm",
        approval: sha256(raw(plan)),
        plan: id,
        arch: "x64",
        version: plan.version,
        channel: plan.channel,
        sparkleVersion: null,
    };
    const claims = json(
        Buffer.from(
            token("test", { iat: now / 1000, exp: now / 1000 + 60 }).split(".")[1],
            "base64url",
        ),
    );
    assert.equal(authorizePackage(config, m, request, claims, now).id, id);
    for (const changed of [
        { run_id: "123" },
        { ref_protected: "false" },
        { exp: now / 1000 },
        { sha: "b".repeat(40) },
        { job_workflow_ref: "other" },
    ]) {
        assert.throws(
            () => authorizePackage(config, m, request, { ...claims, ...changed }, now),
            Rejected,
        );
    }
    assert.throws(
        () => authorizePackage(config, { ...m, arch: "arm64" }, request, claims, now),
        Rejected,
    );
    assert.throws(
        () => authorizePackage(config, { ...m, kind: "sparkle" }, request, claims, now),
        Rejected,
    );
});

test("a Linux source must bind the actual package, channel, keyring and operator pins", () => {
    const pin = {
        packages: ["example"],
        component: "main",
        baseUrl: "https://example.test/v3/org/proj/deb",
        fingerprints: ["A".repeat(40)],
        keySha256: "a".repeat(64),
    };
    const deb = { arch: "x64", name: "test.deb", sha256: "b".repeat(64) };
    const pkg = {
        arch: "x64",
        nativeArch: "amd64",
        file: deb.name,
        repository: "apt",
        packageName: "example",
        packageVersion: "1.2.3-1",
        channel: "stable",
        baseUrl: pin.baseUrl,
        component: "main",
        repoId: null,
        requirePackageSig: false,
        packageFingerprints: [],
        fingerprints: pin.fingerprints,
        keySha256: pin.keySha256,
        sha256: deb.sha256,
    };
    const run = (change) =>
        checkPackage(
            { arch: "x64", repositoryPackages: [{ ...pkg, ...change }] },
            deb,
            { channel: "stable", repositories: ["apt"] },
            "apt",
            { apt: pin },
        );
    run({});
    for (const change of [
        { channel: "beta" },
        { component: "old" },
        { keySha256: "c".repeat(64) },
        { sha256: pin.keySha256 },
        { baseUrl: "https://other.test" },
        { packageName: "other" },
    ]) {
        assert.throws(() => run(change), Rejected);
    }
});

function nightly({ revision = commit, time = now, releaseId = id, sequence = 10 } = {}) {
    const version = `2.15.1-nightly.${revision.slice(0, 12)}`;
    const changes = `Commit ${revision}`;
    const plan = {
        ...approval,
        id: releaseId,
        mode: "scheduled",
        version,
        changes,
        commit: revision,
        issuedAt: iso(time - HOUR),
        expiresAt: iso(time + HOUR),
    };
    const manifest = { ...index, releaseId, version, changes, commit: revision };
    const header = {
        ...head,
        releaseId,
        sequence,
        issuedAt: iso(time),
        expiresAt: iso(time + 168 * HOUR),
    };
    return task({ plan, manifest, header, claims: { sha: revision } });
}

function temp(t) {
    const dir = mkdtempSync(fileURLToPath(new URL("./state-", import.meta.url)));
    t.after(() => rmSync(dir, { recursive: true }));
    return dir;
}

function signAndAcknowledge(ledger, job, time) {
    ledger.reserve(job, ledger.check(job, time), time);
    const signature = ledger.sign(
        job,
        (device, key, type, bytes) => channel[0].signature(type, bytes),
        time,
    );
    ledger.beginSubmission(job);
    ledger.acknowledge(job);
    return signature;
}

function currentHead(job, signature) {
    return {
        payloadType: HEAD,
        payload: job.bytes.toString("base64"),
        signatures: [signature, channel[1].signature(HEAD, job.bytes)],
    };
}

test("delegation upgrades verify both sources before selecting the newest revision", (t) => {
    const dir = temp(t);
    const path = `${dir}/config`;
    const settings = {
        ...options,
        scope: { ...series, policyVersion: 2 },
        stateFile: `${dir}/state`,
        rootsFile: `${dir}/roots`,
        delegationFile: `${dir}/local`,
    };
    const cache = delegationCache(settings);
    const bundle = (revision, policyVersion, expiresAt = policy.expiresAt) => {
        const bytes = raw({
            ...policy,
            revision,
            expiresAt,
            policies: [{ ...policy.policies[0], policyVersion }],
        });
        return raw({
            roots: trusted,
            delegation: {
                payloadType: POLICY,
                payload: bytes.toString("base64"),
                signatures: roots.map((k) => k.signature(POLICY, bytes)),
            },
        });
    };
    writeFileSync(path, raw(settings));
    writeFileSync(settings.rootsFile, raw(trusted));
    writeFileSync(settings.delegationFile, bundle(3, 2));
    const load = () => loadConfig(path, now);
    assert.equal(load().delegationRevision, 3);
    const serving = { ...settings, scope: series, delegationFile: `${dir}/serving` };
    writeFileSync(`${dir}/serving-config`, raw(serving));
    writeFileSync(serving.delegationFile, bundle(1, 1));
    writeFileSync(delegationCache(serving), bundle(2, 1));
    writeFileSync(cache, bundle(4, 2));
    assert.equal(loadConfig(`${dir}/serving-config`, now).delegationRevision, 2);
    assert.equal(load().delegationRevision, 4);
    writeFileSync(cache, bundle(2, 1, iso(now - HOUR)));
    assert.equal(load().delegationRevision, 3);
    writeFileSync(cache, bundle(3, 2));
    assert.equal(load().delegationRevision, 3);
    writeFileSync(cache, bundle(3, 2, iso(now + HOUR)));
    assert.throws(load, /conflicting/);
    writeFileSync(cache, bundle(4, 2));
    assert.equal(load().delegationRevision, 4);
    writeFileSync(cache, bundle(4, 2, iso(now - HOUR)));
    assert.throws(load, /expired/);
    writeFileSync(cache, bundle(4, 1));
    assert.throws(load, /rollback/);
    writeFileSync(cache, bundle(4, 3));
    assert.throws(load, /mismatched policyVersion/);
    writeFileSync(cache, bundle(2, 3));
    assert.throws(load, /rollback/);
    const invalid = json(bundle(2, 1));
    invalid.delegation.signatures[0] = delegation.signatures[0];
    writeFileSync(cache, raw(invalid));
    assert.throws(load, /signature/);
});

test("dual root delegation authorizes only the pinned channel and distinct keys", () => {
    assert.deepEqual(verifyEnvelope(delegation, POLICY, trusted), policy);
    assert.throws(() => verifyEnvelope(delegation, HEAD, trusted), Rejected);
    const signatures = [delegation.signatures[1], delegation.signatures[1]];
    assert.throws(() => verifyEnvelope({ ...delegation, signatures }, POLICY, trusted), Rejected);
    assert.throws(
        () =>
            configure(
                options,
                channel.map((k) => k.key),
                { roots: trusted, delegation },
                now,
            ),
        /untrusted delegation/,
    );
    assert.throws(
        () =>
            configure(
                { ...options, keyid: trusted[0].keyid },
                trusted,
                { roots: trusted, delegation },
                now,
            ),
        /not delegated/,
    );
});

test("offline root merge retains exact policy bytes and verifies both independent signatures", (t) => {
    const directory = temp(t);
    const payload = Buffer.from(`${JSON.stringify(
        { ...policy, expiresAt: iso(Date.now() + HOUR) },
        null,
        2,
    )}
`);
    const inputs = [
        payload,
        raw(trusted),
        ...roots.map((root) => raw(root.signature(POLICY, payload))),
    ];
    const paths = inputs.map((input, i) => {
        const path = `${directory}/${i}`;
        writeFileSync(path, input);
        return path;
    });
    const result = rootCommand(["merge", ...paths]);
    assert.deepEqual(result.roots, trusted);
    assert.equal(result.delegation.payload, payload.toString("base64"));
    assert.deepEqual(verifyEnvelope(result.delegation, POLICY, trusted), json(payload));
});

test("exact approval, every target and file, object URL and encoded bytes are bound", () => {
    const input = task();
    assert.deepEqual(validate(input, config, now).index, index);
    assert.throws(
        () => validate({ ...input, approvalSig: Buffer.alloc(64).toString("base64") }, config, now),
        /human approval/,
    );
    assert.throws(() => validate({ ...input, evidence: [] }, config, now), /incomplete evidence/);
    assert.throws(
        () => validate({ ...input, index: encode({ ...index, changes: "" }) }, config, now),
        /digest/,
    );
    assert.throws(
        () => validate(task({ meta: { ...metadata, publish: true } }), config, now),
        /publish/,
    );
    const targets = [{ ...index.targets[0], url: url.replace("cdn", "cdn-alternate") }];
    assert.throws(() => validate(task({ manifest: { ...index, targets } }), config, now), /URL/);
    assert.throws(
        () => validate(task({ plan: { ...approval, ref: "staging" } }), config, now),
        /ref/,
    );
    assert.throws(
        () =>
            validate(task({ header: { ...head, expiresAt: iso(now + 169 * HOUR) } }), config, now),
        /lifetime/,
    );
    assert.throws(() => json(Buffer.from('{"ref":"a","r\\u0065f":"b"}')), /duplicate/);
});

test("the signer accepts multilingual approvals within the API limit in UTF-8", () => {
    const changes = "文".repeat(30000);
    const plan = {
        ...approval,
        changes,
        translations: { "zh-CN": changes, "zh-TW": changes, "ja-JP": "文".repeat(10000) },
    };
    const input = task({ plan, manifest: { ...index, changes } });
    assert.deepEqual(validate(input, config, now).approval.translations, plan.translations);
});

test("GitHub publication requires a signed preparation for the same build and index", (t) => {
    const local = configure(
        { ...options, publishGithub: true, stateFile: `${temp(t)}/state.sqlite` },
        trusted,
        { roots: trusted, delegation },
        now,
    );
    const github = {
        plan: { ...approval, publishGithub: true },
        manifest: { ...index, files: [{ ...file, publish: true }] },
        meta: { ...metadata, publish: true },
    };
    assert.throws(() => validate(task(github), local, now), /preparation/);
    const input = task({ ...github, header: { ...head, operation: "prepare" } });
    assert.throws(() => validate({ ...input, evidence: [] }, local, now), /evidence/);
    const prepare = validate(input, local, now);
    checkEvidence(prepare, local, run, jwks, now);
    const later = now + 2 * HOUR;
    const header = {
        ...head,
        sequence: 11,
        issuedAt: iso(later),
        expiresAt: iso(later + 168 * HOUR),
    };
    initializeLedger(local);
    const ledger = new Ledger(local);
    try {
        const preparation = {
            payloadType: HEAD,
            payload: prepare.bytes.toString("base64"),
            signatures: [signAndAcknowledge(ledger, prepare, now)],
        };
        const final = { ...task({ ...github, header }), preparation, evidence: [] };
        assert.throws(() => validate(final, local, later), /signature count/);
        preparation.signatures.push(channel[1].signature(HEAD, prepare.bytes));
        const { files, ...fields } = github.manifest;
        const changed = task({ ...github, manifest: { files, ...fields }, header });
        assert.throws(
            () => validate({ ...changed, preparation }, local, later),
            /mismatched sha256/,
        );
        assert.throws(() => validate(final, local, Date.parse(head.expiresAt)), /preparation/);
        const otherRun = validate({ ...final, runId: run.id + 1 }, local, later);
        assert.throws(() => ledger.check(otherRun, later), /preparation/);
        const publication = validate(final, local, later);
        signAndAcknowledge(ledger, publication, later);
        assert.equal(ledger.latest().kind, "publish");
    } finally {
        ledger.db.close();
    }
});

const mirrorBase = "https://mirror.invalid/files/";
const mirrorUrl = url.replace(base, mirrorBase);
const mirrored = configure(
    { ...options, downloadPrefixes: [base, mirrorBase] },
    trusted,
    { roots: trusted, delegation },
    now,
);

test("each mirror requires approval and the exact object path under a pinned prefix", () => {
    const withMirrors = (mirrors, approved = true) =>
        task({
            plan: { ...approval, mirrors: approved },
            header: {
                ...head,
                operation: approved ? "prepare" : "publish",
            },
            manifest: { ...index, targets: [{ ...index.targets[0], mirrors }] },
        });
    const accepted = validate(withMirrors([mirrorUrl]), mirrored, now);
    assert.deepEqual(accepted.index.targets[0].mirrors, [mirrorUrl]);
    assert.throws(() => validate(withMirrors([mirrorUrl], false), mirrored, now), Rejected);
    assert.throws(() => validate(withMirrors([mirrorUrl]), config, now), Rejected);
    for (const other of [
        mirrorUrl.replace(mirrorBase, "https://other.invalid/"),
        mirrorUrl.replace(file.sha256, "0".repeat(64)),
        `${mirrorUrl}?download=1`,
    ]) {
        assert.throws(() => validate(withMirrors([mirrorUrl, other]), mirrored, now), Rejected);
    }
});

for (const [operation, stage] of [
    ["renew", "prepare"],
    ["pause", "prepare"],
    ["renew", "publish"],
    ["pause", "publish"],
]) {
    test(`a single acknowledged ${stage} signature for B cannot block ${operation} of A`, (t) => {
        const local = { ...mirrored, stateFile: `${temp(t)}/state.sqlite` };
        initializeLedger(local);
        const ledger = new Ledger(local);
        try {
            const previous = validate(task(), local, now);
            const online = currentHead(previous, signAndAcknowledge(ledger, previous, now));
            const releaseId = "40000000-0000-4000-8000-000000000002";
            const version = { version: "1.0.1", versionCode: 2, commit: "b".repeat(40) };
            const successor = {
                plan: { ...approval, ...version, id: releaseId, mirrors: stage === "prepare" },
                manifest: {
                    ...index,
                    ...version,
                    releaseId,
                    targets:
                        stage === "prepare"
                            ? [{ ...index.targets[0], mirrors: [mirrorUrl] }]
                            : index.targets,
                },
                claims: { sha: version.commit, workflow_sha: version.commit },
            };
            const next = task({
                ...successor,
                header: { ...head, releaseId, operation: stage, sequence: 11 },
            });
            const partial = validate({ ...next, currentHead: online }, local, now);
            const first = signAndAcknowledge(ledger, partial, now);
            const later = now + (operation === "renew" ? 97 : 1) * HOUR;
            const header = {
                ...head,
                operation,
                sequence: 12,
                issuedAt: iso(later),
                expiresAt: iso(later + 168 * HOUR),
            };
            const unpublished = task({ ...successor, header: { ...header, releaseId } });
            const incomplete = {
                payloadType: HEAD,
                payload: partial.bytes.toString("base64"),
                signatures: [first],
            };
            assert.throws(
                () => validate({ ...unpublished, currentHead: incomplete }, local, later),
                /signature count/,
            );
            const pending = validate(
                { ...unpublished, evidence: [], currentHead: online },
                local,
                later,
            );
            assert.throws(() => ledger.check(pending, later), Rejected);
            const current = validate(
                { ...task({ header }), evidence: [], currentHead: online },
                local,
                later,
            );
            signAndAcknowledge(ledger, current, later);
            assert.equal(ledger.latest().release, id);
            assert.equal(ledger.latest().kind, operation);
            assert.throws(() => ledger.check(partial, now), /rollback/);
        } finally {
            ledger.db.close();
        }
    });
}

for (const operation of ["renew", "pause"]) {
    test(`only the live release may use the prior policy for ${operation}`, (t) => {
        const stateFile = `${temp(t)}/state.sqlite`;
        const local = { ...config, stateFile };
        const payload = raw({
            ...policy,
            revision: 2,
            policies: [{ ...policy.policies[0], policyVersion: 2 }],
        });
        const upgraded = configure(
            {
                ...options,
                stateFile,
                scope: { ...series, policyVersion: 2 },
                renewHours: 24,
            },
            trusted,
            {
                roots: trusted,
                delegation: {
                    payloadType: POLICY,
                    payload: payload.toString("base64"),
                    signatures: roots.map((key) => key.signature(POLICY, payload)),
                },
            },
            now,
        );
        initializeLedger(local);
        const old = new Ledger(local);
        const next = new Ledger(upgraded);
        try {
            const publication = validate(task(), local, now);
            const online = currentHead(publication, signAndAcknowledge(old, publication, now));
            const releaseId = crypto.randomUUID();
            const partial = validate(
                task({
                    plan: { ...approval, policyVersion: 2, id: releaseId, versionCode: 2 },
                    manifest: { ...index, releaseId, versionCode: 2 },
                    header: { ...head, releaseId, policyVersion: 2, sequence: 11 },
                }),
                upgraded,
                now,
            );
            signAndAcknowledge(next, partial, now);
            const later = now + 97 * HOUR;
            const times = { issuedAt: iso(later), expiresAt: iso(later + 168 * HOUR) };
            const maintenance = validate(
                {
                    ...task({ header: { ...head, operation, sequence: 12, ...times } }),
                    currentHead: online,
                    evidence: [],
                },
                local,
                later,
            );
            signAndAcknowledge(old, maintenance, later);
            assert.equal(old.latest().release, publication.id);
            const anotherId = crypto.randomUUID();
            const obsolete = validate(
                task({
                    plan: {
                        ...approval,
                        id: anotherId,
                        versionCode: 3,
                        issuedAt: iso(later),
                        expiresAt: iso(later + 2 * HOUR),
                    },
                    manifest: { ...index, releaseId: anotherId, versionCode: 3 },
                    header: { ...head, releaseId: anotherId, sequence: 13, ...times },
                }),
                local,
                later,
            );
            assert.throws(() => old.check(obsolete, later), /policy rollback/);
        } finally {
            old.db.close();
            next.db.close();
        }
    });
}

test("observing B's dual signature prevents replaying A after restart", (t) => {
    const local = { ...config, stateFile: `${temp(t)}/state.sqlite` };
    initializeLedger(local);
    let ledger = new Ledger(local);
    try {
        const first = validate(task(), local, now);
        const old = currentHead(first, signAndAcknowledge(ledger, first, now));
        const releaseId = "40000000-0000-4000-8000-000000000002";
        const next = {
            plan: { ...approval, id: releaseId, versionCode: 2 },
            manifest: { ...index, releaseId, versionCode: 2 },
        };
        const second = validate(
            {
                ...task({ ...next, header: { ...head, releaseId, sequence: 11 } }),
                currentHead: old,
            },
            local,
            now,
        );
        const online = currentHead(second, signAndAcknowledge(ledger, second, now));
        const later = now + 97 * HOUR;
        const header = {
            ...head,
            operation: "renew",
            sequence: 12,
            issuedAt: iso(later),
            expiresAt: iso(later + 168 * HOUR),
        };
        const stale = validate({ ...task({ header }), currentHead: online }, local, later);
        assert.throws(() => ledger.check(stale, later), /renewal/);
        ledger.db.close();
        ledger = new Ledger(local);
        const replay = validate({ ...task({ header }), currentHead: old }, local, later);
        assert.throws(() => ledger.check(replay, later), /rollback/);
        const renew = validate(
            {
                ...task({ ...next, header: { ...header, releaseId } }),
                currentHead: online,
            },
            local,
            later,
        );
        signAndAcknowledge(ledger, renew, later);
    } finally {
        ledger.db.close();
    }
});

test("scheduled versions bind the commit and pin safe source paths and JSON pointers", () => {
    const example = nightly({ revision: `abcdef123456${"a".repeat(28)}` });
    assert.equal(validate(example, scheduled, now).approval.version, "2.15.1-nightly.abcdef123456");
    const input = nightly({ revision: `000123456789${"a".repeat(28)}` });
    const plan = validate(input, scheduled, now).approval;
    assert.equal(plan.version, "2.15.1-nightly.000123456789");
    assert.throws(() => validate(input, config, now), /approver/);
    assert.throws(
        () => validate(task({ plan: { ...plan, changes: "different" } }), scheduled, now),
        /scheduled/,
    );
    for (const version of [
        "2.15.1-nightly.g000123456789",
        "2.15.1-nightly.000123456780",
        "2.15.1-nightly.1",
    ]) {
        assert.throws(
            () => validate(task({ plan: { ...plan, version } }), scheduled, now),
            /scheduled/,
        );
    }
    assert.throws(
        () =>
            configure(
                { ...options, schedule, publishGithub: true },
                trusted,
                { roots: trusted, delegation },
                now,
            ),
        /schedule/,
    );
    for (const entry of [
        { versionFile: "/x" },
        { versionFile: "a/../b" },
        { versionFile: "a//b" },
        { versionFile: "a/./b" },
        { versionFile: "x?ref=y" },
        { versionFile: "a".repeat(257) },
        { basePointer: "/bad~" },
        { basePointer: "path" },
        { codePointer: "/~2" },
        { codePointer: `/${"a".repeat(128)}` },
        { codePointer: schedule.basePointer },
    ]) {
        assert.throws(
            () =>
                configure(
                    { ...options, schedule: { ...schedule, ...entry } },
                    trusted,
                    { roots: trusted, delegation },
                    now,
                ),
            /schedule/,
        );
    }
});

test("nightly reads base and code from the exact protected descendant commit", async (t) => {
    t.mock.method(Date, "now", () => now);
    const githubTokenFile = `${temp(t)}/token`;
    writeFileSync(githubTokenFile, "x".repeat(64), { mode: 0o600 });
    const job = validate(nightly(), scheduled, now);
    const previous = "b".repeat(40);
    const source = { "~base": "2.15.1", code: 1 };
    let branch = { protected: true, commit: { sha: commit } };
    let comparison = { status: "ahead", behind_by: 0 };
    t.mock.method(globalThis, "fetch", async (address, init) => {
        const api = `https://api.github.com/repos/${repository}`;
        if (address === url) {
            return new Response(artifact);
        }
        if (address === "https://token.actions.githubusercontent.com/.well-known/jwks") {
            return Response.json(jwks);
        }
        assert.ok(address.startsWith(api));
        switch (address.slice(api.length)) {
            case "/actions/runs/456":
                return Response.json(run);
            case `/contents/${run.path}?ref=${commit}`:
                return new Response(workflow);
            case `/contents/build/version.json?ref=${commit}`:
                assert.equal(init.headers.accept, "application/vnd.github.raw+json");
                return new Response(
                    Buffer.concat([Buffer.from("\uFEFF"), raw({ "ver/sion": source })]),
                );
            case "/branches/main":
                return Response.json(branch);
            case `/compare/${previous}...${commit}?per_page=1`:
                return Response.json(comparison);
            default:
                assert.fail(address);
        }
    });
    const verify = (settings = schedule) =>
        verifyBuild(job, { ...scheduled, githubTokenFile, schedule: settings }, previous);
    await verify();
    await assert.rejects(verify({ ...schedule, codePointer: "/constructor" }), /pointer/);
    source.code = "1";
    await assert.rejects(verify(), /source commit/);
    source.code = 2;
    await assert.rejects(verify(), /source commit/);
    source.code = 1;
    source["~base"] = "2.0.0";
    await assert.rejects(verify(), /source commit/);
    source["~base"] = "2.15.1";
    branch = { protected: false, commit: { sha: commit } };
    await assert.rejects(verify(), /protected/);
    branch = { protected: true, commit: { sha: commit.slice(0, 12) + "b".repeat(28) } };
    await assert.rejects(verify(), /protected/);
    comparison = { status: "diverged", behind_by: 1 };
    await assert.rejects(verify(), /diverged/);
});

test("a lost Nightly submission requires confirmation of the exact unsigned attempt", (t) => {
    const local = { ...scheduled, stateFile: `${temp(t)}/state.sqlite` };
    initializeLedger(local);
    let ledger = new Ledger(local);
    try {
        const first = validate(nightly(), local, now);
        const online = currentHead(first, signAndAcknowledge(ledger, first, now));
        const revision = "b".repeat(40);
        const build = (sequence, time) =>
            validate(
                {
                    ...nightly({ releaseId: crypto.randomUUID(), revision, sequence, time }),
                    currentHead: online,
                },
                local,
                time,
            );
        const start = now + 6 * HOUR;
        const lost = build(11, start);
        ledger.reserve(lost, ledger.check(lost, start), start);
        ledger.sign(lost, () => channel[0].signature(HEAD, lost.bytes), start);
        ledger.beginSubmission(lost);
        ledger.db.close();
        ledger = new Ledger(local);
        const later = start + 97 * HOUR;
        const retry = build(12, later);
        const receipt = { id: lost.id, digest: lost.digest, commit: revision };
        assert.equal(ledger.unconfirmed(retry).id, lost.id);
        for (const invalid of [null, { id }, { digest: first.digest }, { commit }]) {
            assert.throws(
                () => ledger.reconcile(retry, invalid && { ...receipt, ...invalid }),
                Rejected,
            );
            assert.throws(() => ledger.check(retry, later), /duplicate/);
        }
        ledger.reconcile(retry, receipt);
        assert.equal(ledger.pending(later), undefined);
        assert.throws(() => ledger.beginSubmission(lost), /stale/);
        assert.equal(ledger.check(retry, later).previousCommit, commit);
        signAndAcknowledge(ledger, retry, later);
        const another = build(13, later + 6 * HOUR);
        assert.equal(ledger.unconfirmed(another), undefined);
        assert.throws(
            () => ledger.reconcile(another, { ...receipt, id: retry.id, digest: retry.digest }),
            Rejected,
        );
        assert.throws(() => ledger.check(another, later + 6 * HOUR), /duplicate/);
    } finally {
        ledger.db.close();
    }
});

test("an unsigned nightly reservation can be rebuilt against the last signed commit", (t) => {
    const local = { ...scheduled, stateFile: `${temp(t)}/state.sqlite` };
    initializeLedger(local);
    let ledger = new Ledger(local);
    try {
        const first = validate(nightly(), local, now);
        const online = currentHead(first, signAndAcknowledge(ledger, first, now));
        const revision = "b".repeat(40);
        const build = (sequence, time) =>
            validate(
                {
                    ...nightly({ releaseId: crypto.randomUUID(), revision, sequence, time }),
                    currentHead: online,
                },
                local,
                time,
            );
        const started = now + 6 * HOUR;
        const interrupted = build(11, started);
        ledger.reserve(interrupted, ledger.check(interrupted, started), started);
        ledger.db.close();
        ledger = new Ledger(local);
        assert.equal(ledger.pending(started), undefined);
        assert.equal(ledger.check(interrupted, started).previousCommit, commit);
        assert.throws(() => ledger.check(build(11, started), started), /sequence/);
        const later = started + 97 * HOUR;
        const retry = build(12, later);
        assert.equal(ledger.check(retry, later).previousCommit, commit);
        ledger.reserve(retry, ledger.check(retry, later), later);
        assert.throws(() => ledger.sign(interrupted, assert.fail, started), /stale/);
        const signature = ledger.sign(retry, () => channel[0].signature(HEAD, retry.bytes), later);
        ledger.db.close();
        ledger = new Ledger(local);
        assert.equal(ledger.pending(later).submitted, false);
        assert.equal(ledger.check(retry, later).retry.signature, signature.sig);
        assert.deepEqual(ledger.sign(retry, assert.fail, later), signature);
        const repeated = later + 6 * HOUR;
        const replacement = build(13, repeated);
        assert.equal(ledger.check(replacement, repeated).previousCommit, commit);
        ledger.reserve(replacement, ledger.check(replacement, repeated), repeated);
        assert.throws(() => ledger.beginSubmission(retry), /stale/);
        const posted = ledger.sign(
            replacement,
            () => channel[0].signature(HEAD, replacement.bytes),
            repeated,
        );
        ledger.beginSubmission(replacement);
        ledger.db.close();
        ledger = new Ledger(local);
        assert.equal(ledger.pending(repeated).sig, posted.sig);
        const afterPost = repeated + 6 * HOUR;
        const duplicate = build(14, afterPost);
        assert.throws(() => ledger.check(duplicate, afterPost), /duplicate/);
        ledger.acknowledge(replacement);
        ledger.db.close();
        ledger = new Ledger(local);
        assert.equal(ledger.pending(afterPost), undefined);
        assert.throws(() => ledger.check(duplicate, afterPost), /duplicate/);
    } finally {
        ledger.db.close();
    }
});

test("nightly signing deduplicates full SHAs and rate limits independent of the source code number", (t) => {
    const local = { ...scheduled, stateFile: `${temp(t)}/state.sqlite` };
    initializeLedger(local);
    const ledger = new Ledger(local);
    try {
        const job = validate(nightly(), local, now);
        signAndAcknowledge(ledger, job, now);
        const publication = { releaseId: "40000000-0000-4000-8000-000000000002", sequence: 11 };
        const revision = commit.slice(0, 12) + "b".repeat(28);
        const later = now + 6 * HOUR;
        const early = validate(nightly({ ...publication, revision }), local, now);
        assert.throws(() => ledger.check(early, now), /frequent/);
        const replay = validate(nightly({ ...publication, time: later }), local, later);
        assert.throws(() => ledger.check(replay, later), /duplicate/);
        const next = validate(nightly({ ...publication, time: later, revision }), local, later);
        assert.equal(next.approval.versionCode, job.approval.versionCode);
        assert.equal(ledger.check(next, later).previousCommit, commit);
        ledger.reserve(next, ledger.check(next, later), later);
        assert.equal(ledger.latest().revision, revision);
    } finally {
        ledger.db.close();
    }
});

test("archived OIDC evidence requires the original successful run and exact GitHub claims", () => {
    const job = validate(task(), config, now);
    checkEvidence(job, config, run, jwks, now);
    assert.throws(
        () => checkEvidence(job, config, { ...run, conclusion: "failure" }, jwks, now),
        /run/,
    );
    for (const claims of [
        { run_attempt: "2" },
        { aud: "other" },
        { ref_protected: "false" },
        { repository_owner_id: "4" },
        { job_workflow_ref: "another" },
        { iat: now / 1000 - 5000 },
    ]) {
        const other = validate(task({ claims }), config, now);
        assert.throws(() => checkEvidence(other, config, run, jwks, now), Rejected);
    }
    job.proofs[0].token = `${job.proofs[0].token.slice(0, -10)}AAAAAAAAAA`;
    assert.throws(() => checkEvidence(job, config, run, jwks, now), Rejected);
});

test("build verification pins workflow and streams object bytes without forwarding tokens", async (t) => {
    t.mock.method(Date, "now", () => now);
    const githubTokenFile = `${temp(t)}/token`;
    writeFileSync(githubTokenFile, "x".repeat(64), { mode: 0o600 });
    let body = artifact;
    let yaml = workflow;
    const job = validate(task(), config, now);
    t.mock.method(globalThis, "fetch", async (address, init) => {
        assert.equal(init.redirect, "error");
        const api = `https://api.github.com/repos/${repository}`;
        if (address.startsWith(api)) {
            assert.equal(init.headers.authorization, `Bearer ${"x".repeat(64)}`);
            if (address.endsWith("/actions/runs/456")) {
                return Response.json(run);
            }
            assert.equal(address, `${api}/contents/${run.path}?ref=${commit}`);
            return new Response(yaml);
        }
        assert.equal(init.headers?.authorization, undefined);
        if (address === url) {
            return new Response(body);
        }
        assert.equal(address, "https://token.actions.githubusercontent.com/.well-known/jwks");
        return Response.json(jwks);
    });
    const verify = () => verifyBuild(job, { ...config, githubTokenFile });
    await verify();
    body = Buffer.alloc(file.bytes);
    await assert.rejects(verify(), /object/);
    body = Buffer.alloc(file.bytes + 10);
    await assert.rejects(verify(), /limit/);
    yaml = Buffer.from("name: altered");
    await assert.rejects(verify(), /workflow/);
});

test("the ledger requires private permissions on both its directory and file", (t) => {
    const dir = temp(t);
    const local = { ...config, stateFile: `${dir}/state.sqlite` };
    chmodSync(dir, 0o750);
    assert.throws(() => initializeLedger(local), /unsafe signing state permissions/);
    chmodSync(dir, 0o700);
    initializeLedger(local);
    chmodSync(local.stateFile, 0o604);
    assert.throws(() => new Ledger(local), /unsafe signing state permissions/);
    chmodSync(local.stateFile, 0o600);
    new Ledger(local).db.close();
});

test("durable reservation, signature retries and renewals survive process restarts", (t) => {
    const local = { ...config, stateFile: `${temp(t)}/state.sqlite` };
    initializeLedger(local);
    assert.throws(() => initializeLedger(local), /EEXIST/);
    let ledger = new Ledger(local);
    const job = validate(task(), local, now);
    ledger.reserve(job, ledger.check(job, now), now);
    const releaseId = "40000000-0000-4000-8000-000000000002";
    const sameCode = task({
        plan: { ...approval, id: releaseId },
        header: { ...head, releaseId, sequence: 11 },
        manifest: { ...index, releaseId },
    });
    assert.throws(() => ledger.check(validate(sameCode, local, now), now), /older/);
    ledger.db.close();
    ledger = new Ledger(local);
    const other = validate(
        task({ header: { ...head, expiresAt: iso(now + 100 * HOUR) } }),
        local,
        now,
    );
    assert.throws(() => ledger.check(other, now), /sequence/);
    const result = ledger.sign(
        job,
        (device, key, type, bytes) => channel[0].signature(type, bytes),
        now,
    );
    ledger.beginSubmission(job);
    ledger.db.close();
    ledger = new Ledger(local);
    try {
        assert.equal(ledger.pending(now).sig, result.sig);
        assert.deepEqual(
            ledger.sign(job, () => assert.fail("signed twice"), now),
            result,
        );
        const later = now + 97 * HOUR;
        const header = {
            ...head,
            sequence: 11,
            operation: "renew",
            issuedAt: iso(later),
            expiresAt: iso(later + 168 * HOUR),
        };
        const noProof = validate({ ...task({ header }), evidence: [] }, local, later);
        assert.throws(() => ledger.check(noProof, later), /dual-signed/);
        const unknown = currentHead(other, channel[0].signature(HEAD, other.bytes));
        const mismatch = validate({ ...task({ header }), currentHead: unknown }, local, later);
        assert.throws(() => ledger.check(mismatch, later), /missing local signature/);
        const online = currentHead(job, result);
        const renew = validate(
            { ...task({ header }), evidence: [], currentHead: online },
            local,
            later,
        );
        ledger.check(renew, later);
        assert.equal(ledger.pending(later), undefined);
        const early = validate(
            {
                ...task({
                    header: {
                        ...header,
                        issuedAt: iso(now),
                        expiresAt: head.expiresAt,
                    },
                }),
                currentHead: online,
            },
            local,
            now,
        );
        assert.throws(() => ledger.check(early, now), /window/);
        const changed = validate(
            {
                ...task({
                    header,
                    manifest: {
                        ...index,
                        targets: [
                            {
                                url,
                                format: "tar_gz",
                                name: file.name,
                                bytes: file.bytes,
                                sha256: file.sha256,
                                ...target,
                            },
                        ],
                    },
                }),
                currentHead: online,
            },
            local,
            later,
        );
        assert.throws(() => ledger.check(changed, later), /renewal/);
        ledger.reserve(renew, ledger.check(renew, later), later);
        assert.throws(() => ledger.check(renew, Date.parse(head.expiresAt)), /renewal/);
        assert.throws(() => ledger.check(job, now), /rollback/);
    } finally {
        ledger.db.close();
    }
});
