import {createPublicKey, verify} from "node:crypto";
import {readToken, scheduledVersion} from "./config.mjs";
import {request} from "./http.mjs";
import {decode, integer, json, match, requireThat, sha256, timestamp} from "./protocol.mjs";

const ISSUER = "https://token.actions.githubusercontent.com";
const JWKS = `${ISSUER}/.well-known/jwks`;

export function claimsFor(proof, jwks) {
    const parts = proof.token.split(".");
    requireThat(parts.length === 3, "invalid evidence token");
    const header = json(decode(parts[0], "base64url", 4096));
    requireThat(
        header.alg === "RS256" && typeof header.kid === "string"
        && !Object.hasOwn(header, "crit") && !Object.hasOwn(header, "b64"),
        "unexpected JWT header",
    );
    const matches = jwks.keys.filter((key) => key.kid === header.kid);
    requireThat(
        matches.length === 1 && matches[0].kty === "RSA"
        && (
            matches[0].alg ?? "RS256"
        ) === "RS256" && (
            matches[0].use ?? "sig"
        ) === "sig",
        "untrusted GitHub OIDC key",
    );
    const key = createPublicKey({key: matches[0], format: "jwk"});
    requireThat(key.asymmetricKeyDetails.modulusLength >= 2048
                && verify(
            "RSA-SHA256", Buffer.from(`${parts[0]}.${parts[1]}`), key,
            decode(parts[2], "base64url", 1024),
        ), "invalid GitHub OIDC signature");
    const claims = json(decode(parts[1], "base64url", 16384));
    requireThat(
        claims.iss === ISSUER && claims.aud === proof.audience,
        "invalid GitHub OIDC scope",
    );
    return claims;
}

export function checkEvidence(job, config, run, jwks, now) {
    const {approval, runId, runAttempt} = job;
    const {repository, ref, workflow, repositoryId, repositoryOwnerId} = config;
    const start = timestamp(run.run_started_at);
    const finish = timestamp(run.updated_at);
    const path = `.github/workflows/${workflow}`;
    requireThat(run.id
                === runId
                && run.run_attempt
                === runAttempt
                && run.head_sha
                === approval.commit
                && run.head_branch
                === ref
                && run.path
                === path
                && run.status
                === "completed"
                && run.conclusion
                === "success"
                && run.repository.id
                === repositoryId
                && run.repository.full_name
                === repository
                && run.repository.owner.id
                === repositoryOwnerId
                && run.event
                === "workflow_dispatch"
                && finish
                >= start
                && finish
                <= now
                + 30_000
                && start
                >= timestamp(approval.issuedAt)
                - 30_000
                && finish
                <= timestamp(job.head.issuedAt)
                + 30_000, "unconfirmed build run");
    const branch = `refs/heads/${ref}`;
    const allowed = new Set([...config.workflows.keys()].map((name) =>
        `${repository}/.github/workflows/${name}@${branch}`));
    const required = {
        repository,
        repository_id: String(repositoryId),
        repository_owner_id: String(repositoryOwnerId),
        ref: branch,
        sha: approval.commit,
        run_id: String(runId),
        run_attempt: String(runAttempt),
        event_name: "workflow_dispatch",
        workflow_ref: `${repository}/${path}@${branch}`,
        workflow_sha: approval.commit,
    };
    const seen = new Set();
    for (const proof of job.proofs) {
        const claims = claimsFor(proof, jwks);
        match(claims, required, Object.keys(required));
        if (Object.hasOwn(claims, "job_workflow_ref") || Object.hasOwn(
            claims,
            "job_workflow_sha",
        )) {
            requireThat(
                allowed.has(claims.job_workflow_ref) && claims.job_workflow_sha === approval.commit,
                "unapproved reusable workflow",
            );
        }
        requireThat(
            claims.ref_protected === "true" || claims.ref_protected === true,
            "unprotected build branch",
        );
        // Archived proof authenticates the metadata at issuance. It is never used to log in.
        const issued = claims.iat * 1000;
        requireThat(
            integer(claims.iat)
            && integer(claims.exp)
            && integer(claims.nbf)
            && claims.nbf
            <= claims.iat
            && claims.iat
            < claims.exp
            && claims.exp
            - claims.iat
            <= 3600
            && issued
            >= Math.max(start, timestamp(approval.issuedAt))
            - 30_000
            && issued
            <= Math.min(finish, now, timestamp(approval.expiresAt))
            + 30_000
            && typeof claims.jti
            === "string"
            && claims.jti.length
            > 0
            && !seen.has(claims.jti),
            "invalid evidence time or repeated token",
        );
        seen.add(claims.jti);
    }
}

function readPointer(value, pointer) {
    for (const token of pointer.slice(1).split("/")) {
        const key = token.replaceAll("~1", "/").replaceAll("~0", "~");
        requireThat(value !== null && typeof value === "object" && Object.hasOwn(value, key)
                    && (
                        !Array.isArray(value) || /^(0|[1-9]\d*)$/.test(key)
                    ), "invalid version pointer");
        value = value[key];
    }
    return value;
}

export async function verifyBuild(job, config, previousCommit) {
    const {approval, runId, index} = job;
    const base = `https://api.github.com/repos/${config.repository}`;
    const headers = {
        authorization: `Bearer ${readToken(config.githubTokenFile)}`,
        accept: "application/vnd.github+json", "user-agent": "apiv3-hsm-signer",
    };
    const github = async (path) => json(await request(base + path, {headers}));
    const contents = (path) => request(
        `${base}/contents/${path}?ref=${approval.commit}`,
        {headers: {...headers, accept: "application/vnd.github.raw+json"}},
    );
    const run = await github(`/actions/runs/${runId}`);
    const jwks = json(await request(JWKS));
    checkEvidence(job, config, run, jwks, Date.now());
    for (const [workflow, digest] of config.workflows) {
        const bytes = await contents(`.github/workflows/${workflow}`);
        requireThat(sha256(bytes) === digest, "unapproved workflow contents");
    }
    const {schedule} = config;
    if (schedule) {
        const bytes = await contents(schedule.versionFile);
        const data = json(bytes.subarray(0, 3).equals(Buffer.from("\uFEFF"))
            ? bytes.subarray(3)
            : bytes);
        const source = readPointer(data, schedule.basePointer);
        const code = readPointer(data, schedule.codePointer);
        if (!approval.baselineRelease) {
            requireThat(
                approval.version === scheduledVersion(schedule, source, approval.commit)
                && approval.versionCode === code,
                "release version differs from source commit",
            );
        }
        if (previousCommit) {
            const comparison = await github(`/compare/${previousCommit}...${approval.commit}?per_page=1`);
            requireThat(
                comparison.status === "ahead" && comparison.behind_by === 0,
                "branch history diverged",
            );
        }
    }
    for (const target of index.targets) {
        for (const patch of target.patches ?? []) {
            await request(patch.urls[0], {
                artifact: {bytes: patch.size, sha256: patch.sha256}, timeout: 600_000,
                headers: {"accept-encoding": "identity"},
            });
        }
    }
    for (const file of index.files) {
        const target = index.targets.find((entry) => entry.name === file.name);
        const path = ["automation", approval.projectId, file.sha256, file.name].join("/");
        await request(target?.url ?? config.downloadPrefixes[0] + path, {
            artifact: file, timeout: 600_000, headers: {"accept-encoding": "identity"},
        });
    }
    if (config.schedule) {
        const branch = await github(`/branches/${encodeURIComponent(config.ref)}`);
        requireThat(
            branch.protected === true && branch.commit.sha === approval.commit,
            "scheduled commit is not the protected branch head",
        );
    }
}
