import {execFileSync, spawn} from "node:child_process";
import {createHash, createPublicKey, verify} from "node:crypto";
import {createReadStream, createWriteStream} from "node:fs";
import {mkdtemp, rm, stat} from "node:fs/promises";
import {createServer} from "node:http";
import {tmpdir} from "node:os";
import {isAbsolute, join} from "node:path";
import {pipeline} from "node:stream/promises";
import {loadConfig, readToken} from "./config.mjs";
import {claimsFor} from "./github.mjs";
import {request} from "./http.mjs";
import {
    decode,
    exact,
    integer,
    json,
    load,
    match,
    requireThat,
    SHA,
    sha256,
    timestamp,
    UUID,
} from "./protocol.mjs";
import {checkApproval} from "./validate.mjs";

export function authorizePackage(config, metadata, task, claims, now) {
    const raw = decode(task.approval, "base64url", 1024 * 1024);
    const approval = checkApproval(task, config, raw, {authorizationSha256: metadata.approval});
    const branch = "refs/heads/" + config.ref;
    const workflow = name => config.repository + "/.github/workflows/" + name + "@" + branch;
    const required = {
        repository: config.repository,
        repository_id: String(config.repositoryId),
        repository_owner_id: String(config.repositoryOwnerId),
        ref: branch,
        sha: approval.commit,
        workflow_sha: approval.commit,
        workflow_ref: workflow(config.workflow),
        event_name: "workflow_dispatch",
        run_id: String(task.runId),
        run_attempt: String(task.runAttempt),
    };
    match(claims, required, Object.keys(required));
    requireThat(
        (
            claims.ref_protected === true || claims.ref_protected === "true"
        )
        && (
            !claims.job_workflow_ref ||
            (
                [...config.workflows.keys()].map(workflow).includes(claims.job_workflow_ref)
                && claims.job_workflow_sha === approval.commit
            )
        )
        && typeof claims.jti
        === "string"
        && claims.jti
        && integer(claims.iat)
        && integer(claims.exp)
        && integer(claims.nbf)
        && claims.nbf
        <= claims.iat
        && claims.iat
        * 1000
        >= now
        - 360000
        && claims.iat
        * 1000
        <= now
        + 5000
        && claims.exp
        * 1000
        > now
        && claims.exp
        - claims.iat
        <= 3600
        && timestamp(approval.issuedAt)
        <= claims.iat
        * 1000
        + 5000
        && timestamp(approval.expiresAt)
        > now
        && config.validUntil
        > now,
        "inactive package approval or workflow",
    );
    const rpm = metadata.kind === "rpm";
    requireThat(
        metadata.version === approval.version && metadata.plan === approval.id
        && metadata.channel === approval.channel
        && approval.targets.some(t => t.platform === (
            rpm
                ? "linux"
                : "macos"
        ) && t.arch === metadata.arch)
        && (
            rpm
                ? approval.repositories?.includes("rpm") && metadata.sparkleVersion === null
                : approval.sparkle
        === true
        && String(approval.macBuildNumber)
        === metadata.sparkleVersion
        ),
        "unexpected package target",
    );
    return approval;
}

class DispatchPending extends Error {
}

async function authenticate(req, policies) {
    const raw = decode(req.headers["x-artifact-metadata"], "base64url", 2048);
    const m = json(raw);
    exact(
        m,
        [
            "kind",
            "arch",
            "channel",
            "version",
            "sparkleVersion",
            "plan",
            "approval",
            "bytes",
            "sha256",
        ],
    );
    requireThat(
        req.headers.authorization?.startsWith("Bearer ") && [
                                                             "rpm",
                                                             "sparkle",
                                                         ].includes(m.kind)
        && ["x64", "arm64"].includes(m.arch) && SHA.test(m.sha256) && SHA.test(m.approval)
        && UUID.test(m.plan) && Object.hasOwn(policies, m.channel),
        "invalid package metadata",
    );
    const channel = policies[m.channel];
    const config = loadConfig(channel.config);
    const policy = channel[m.kind];
    requireThat(
        policy && integer(m.bytes, config.maxFileBytes)
        && req.headers["content-length"] === String(m.bytes),
        "invalid package policy or size",
    );
    const claims = claimsFor({
        token: req.headers.authorization.slice(7), audience: "apiv3:package:v1:" + sha256(raw),
    }, json(await request("https://token.actions.githubusercontent.com/.well-known/jwks")));
    const getTask = async () => {
        const data = await request(
            config.base + "/signing/" + config.scope.channelId + "/package/" + m.plan,
            {headers: {authorization: "Bearer " + readToken(config.apiTokenFile)}, allowEmpty: true},
        );
        if (!data) {
            throw new DispatchPending();
        }
        return json(data);
    };
    const task = await getTask();
    const approval = authorizePackage(config, m, task, claims, Date.now());
    const headers = {
        authorization: "Bearer " + readToken(config.githubTokenFile),
        accept: "application/vnd.github.raw+json", "user-agent": "apiv3-package-signer",
    };
    const github = "https://api.github.com/repos/" + config.repository;
    for (const [name, digest] of config.workflows) {
        const file = await request(github + "/contents/.github/workflows/" + name + "?ref="
                                   + approval.commit, {headers});
        requireThat(sha256(file) === digest, "unexpected package workflow revision");
    }
    const run = json(await request(
        github + "/actions/runs/" + task.runId,
        {headers: {...headers, accept: "application/vnd.github+json"}},
    ));
    requireThat(
        run.status === "in_progress" && run.head_sha === approval.commit
        && run.run_attempt === task.runAttempt && run.run_number > 0,
        "unexpected build run",
    );
    return {
        m, policy, run, recheck: async () => {
            const current = await getTask();
            requireThat(current.runId
                        === task.runId
                        && current.runAttempt
                        === task.runAttempt
                        && current.approval
                        === task.approval
                        && timestamp(approval.expiresAt)
                        > Date.now()
                        && config.validUntil
                        > Date.now(), "package approval expired");
        },
    };
}

function signRpm(file, metadata, policy, run) {
    const {fingerprint, home, packageName} = policy;
    requireThat(
        isAbsolute(home) && /^(?:[0-9A-F]{40}|[0-9A-F]{64})$/.test(fingerprint),
        "invalid RPM signing policy",
    );
    const options = {
        env: {GNUPGHOME: home, LANG: "C", PATH: "/usr/bin:/bin"},
        timeout: 60000, maxBuffer: 16384, encoding: "utf8",
    };
    const details = execFileSync("/usr/bin/rpm", [
        "-qp", "--nosignature", "--queryformat",
        "%{NAME}\\n%{ARCH}\\n%{EPOCHNUM}\\n%{VERSION}\\n%{RELEASE}", file,
    ], options);
    const [name, arch, epoch, version, release] = details.split("\n");
    const expected = metadata.version.includes("-nightly.")
        ? metadata.version.replace("-nightly.", "+nightly." + run.run_number + ".")
        : metadata.version.replace("-", "~");
    requireThat(
        name === packageName && arch === (
                 metadata.arch === "x64"
                     ? "x86_64"
                     : "aarch64"
             )
        && epoch === "0" && version === expected && release === "1",
        "RPM contents differ from authorized package",
    );
    execFileSync("/usr/bin/rpmsign", [
        "--define", "_gpg_name " + fingerprint,
        "--define", "_openpgp_sign_id " + fingerprint, "--resign", file,
    ], options);
}

async function signSparkle(file, metadata, policy) {
    const {verifySparkle} = await import("./verify-sparkle.mjs");
    await verifySparkle(file, metadata, policy);
    const {command, module, tokenSerial, ckaIdHex, pinFile} = policy;
    requireThat([command, module, pinFile].every(isAbsolute), "invalid PKCS#11 adapter");
    const child = spawn(
        command, ["sparkle-ed25519", module, tokenSerial, ckaIdHex, pinFile],
        {stdio: ["pipe", "pipe", "ignore"], timeout: 90000, killSignal: "SIGKILL"},
    );
    const data = [];
    const done = new Promise((resolve, reject) => {
        child.on("error", reject);
        child.on(
            "close",
            status => status === 0
                ? resolve()
                : reject(new Error("device failed")),
        );
        child.stdout.on("data", chunk => {
            data.push(chunk);
            if (Buffer.concat(data).length > 64) {
                child.kill("SIGKILL");
            }
        });
    });
    await Promise.all([done, pipeline(createReadStream(file), child.stdin)]);
    const signature = Buffer.concat(data);
    const key = createPublicKey({
        format: "jwk", key: {
            kty: "OKP", crv: "Ed25519",
            x: decode(policy.publicKey, "base64", 32).toString("base64url"),
        },
    });
    const {readFile} = await import("node:fs/promises");
    requireThat(
        signature.length === 64 && verify(null, await readFile(file), key, signature),
        "incorrect Ed25519 signature",
    );
    return signature;
}

async function serve(req, res, policies) {
    requireThat(req.url === "/sign-package" && req.method === "POST", "unexpected endpoint");
    const {m, policy, run, recheck} = await authenticate(req, policies);
    const dir = await mkdtemp(join(tmpdir(), "apiv3-package-"));
    const file = join(
        dir,
        m.kind === "rpm"
            ? "package.rpm"
            : "archive.zip",
    );
    try {
        const hash = createHash("sha256");
        req.on("data", chunk => hash.update(chunk));
        await pipeline(req, createWriteStream(file, {flags: "wx", mode: 0o600}));
        requireThat(
            (
                await stat(file)
            ).size === m.bytes && hash.digest("hex") === m.sha256,
            "package digest mismatch",
        );
        await recheck();
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("Content-Type", "application/octet-stream");
        if (m.kind === "rpm") {
            signRpm(file, m, policy, run);
            res.setHeader(
                "Content-Length",
                (
                    await stat(file)
                ).size,
            );
            await pipeline(createReadStream(file), res);
        } else {
            const signature = await signSparkle(file, m, policy);
            res.setHeader("Content-Length", signature.length);
            res.end(signature);
        }
    } finally {
        await rm(dir, {recursive: true, force: true});
    }
}

if (import.meta.main) {
    process.umask(0o077);
    const {port, channels} = load(process.argv[2]);
    requireThat(integer(port, 65535), "expected a local port");
    const server = createServer({requestTimeout: 15 * 60_000, maxHeaderSize: 40960}, (req, res) => {
        serve(req, res, channels).catch(error => {
            if (!res.headersSent && error instanceof DispatchPending) {
                res.writeHead(
                    503,
                    {"Content-Type": "application/json", "Retry-After": "5", Connection: "close"},
                );
                res.end(JSON.stringify({code: "RUN_RECOVERY_PENDING"}));
                return;
            }
            if (!res.headersSent) {
                res.writeHead(403, {Connection: "close"});
            }
            res.end();
        });
    });
    server.maxConnections = 8;
    server.listen(port, "127.0.0.1");
}
