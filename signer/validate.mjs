import { verify } from "node:crypto";
import { HOUR, https, scheduledVersion, TARGET, targetName } from "./config.mjs";
import {
    decode,
    exact,
    HEAD,
    integer,
    json,
    match,
    pae,
    publicKey,
    requireThat,
    SCOPE,
    SERIES,
    SHA,
    sha256,
    timestamp,
    UUID,
    verifyEnvelope,
} from "./protocol.mjs";

import { checkPackage } from "./repositories.mjs";

const FILE = ["name", "bytes", "sha256", "publish"];
const BUILD = ["repositoryId", "repository", "ref", "workflow", "publishGithub"];
const RELEASE = ["repositoryId", "commit", "version", "versionCode", "changes"];

const optional = (obj, keys) => keys.filter((key) => Object.hasOwn(obj, key));
const roles = (obj) =>
    optional(obj, [
        "repository",
        "arch",
        "sparkle",
        "sparkleSignature",
        "sparkleVersion",
        "installerFor",
    ]);

function checkTargets(list, config, extra, repositories = []) {
    requireThat(Array.isArray(list) && list.length === config.targets.size, "incomplete targets");
    const remaining = new Map(config.targets);
    for (const item of list) {
        const packages = extra.length && item.platform === "linux" && repositories.length;
        exact(item, [
            ...TARGET,
            ...extra,
            ...(extra.length ? optional(item, ["mirrors", "patches"]) : []),
            ...(packages ? ["repositories", "repositoryPackages"] : []),
        ]);
        if (packages) {
            requireThat(
                JSON.stringify(item.repositories) === JSON.stringify(repositories),
                "mismatched repositories",
            );
        }
        const name = targetName(item);
        requireThat(
            TARGET.every((key) => typeof item[key] === "string" && !item[key].includes("/"))
                && (!extra.length || remaining.get(name) === item.format)
                && remaining.delete(name),
            "unexpected or duplicate target",
        );
    }
}

export function checkApproval(task, config, raw, head) {
    const approval = json(raw);
    exact(approval, [
        ...SERIES,
        ...BUILD,
        "id",
        "commit",
        "version",
        "versionCode",
        "changes",
        "mode",
        "targets",
        "issuedAt",
        "expiresAt",
        ...optional(approval, [
            "translations",
            "draftRevision",
            "repositories",
            "sparkle",
            "mirrors",
            "baselineRelease",
            "macBuildNumber",
        ]),
    ]);
    const repositories = approval.repositories ?? [];
    requireThat(
        Array.isArray(repositories)
            && new Set(repositories).size === repositories.length
            && repositories.every((v) => v === "apt" || v === "rpm")
            && typeof (approval.sparkle ?? false) === "boolean"
            && (approval.sparkle
                ? integer(approval.macBuildNumber, 2147483647)
                : approval.macBuildNumber === undefined)
            && typeof (approval.mirrors ?? false) === "boolean",
        "invalid destinations",
    );
    if (approval.baselineRelease) {
        requireThat(
            config.schedule && UUID.test(approval.baselineRelease),
            "unexpected release baseline",
        );
    }
    match(approval, config.scope, SERIES);
    match(approval, config, BUILD);
    requireThat(
        sha256(raw) === head.authorizationSha256
            && task.id === approval.id
            && typeof approval.commit === "string"
            && /^[a-f0-9]{40}$/.test(approval.commit)
            && integer(approval.versionCode, 2147483647)
            && typeof approval.version === "string"
            && approval.version.length <= 64
            && /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(approval.version)
            && typeof approval.changes === "string"
            && approval.changes.length <= 32768
            && approval.changes.isWellFormed(),
        "invalid release approval",
    );
    const start = timestamp(approval.issuedAt);
    const end = timestamp(approval.expiresAt);
    requireThat(
        start < end && end - start <= config.approvalHours * HOUR,
        "invalid approval lifetime",
    );
    checkTargets(approval.targets, config, []);
    if (config.schedule) {
        const schedule = config.schedule;
        requireThat(
            approval.mode === "scheduled"
                && task.approvalKey === null
                && task.approvalSig === null
                && !approval.publishGithub
                && approval.changes === `Commit ${approval.commit}`
                && approval.version
                    === scheduledVersion(schedule, approval.version.split("-")[0], approval.commit),
            "scheduled release outside policy",
        );
    } else {
        requireThat(
            approval.mode === "manual" && config.approvalKeys.includes(task.approvalKey),
            "untrusted approver",
        );
        const signature = decode(task.approvalSig, "base64", 64);
        requireThat(
            signature.length === 64
                && verify(
                    "sha256",
                    raw,
                    {
                        key: publicKey(task.approvalKey),
                        dsaEncoding: "ieee-p1363",
                    },
                    signature,
                ),
            "invalid human approval",
        );
    }
    return approval;
}

function checkIndex(index, config, approval) {
    exact(index, [...SCOPE, "releaseId", ...RELEASE, "targets", "files"]);
    match(index, approval, [...SCOPE, ...RELEASE]);
    requireThat(
        index.releaseId === approval.id
            && Array.isArray(index.files)
            && integer(index.files.length, 128),
        "invalid release index",
    );
    const files = new Map();
    for (const file of index.files) {
        exact(file, [...FILE, ...roles(file), ...optional(file, ["url"])]);
        if (Object.hasOwn(file, "url")) {
            const path = ["automation", approval.projectId, file.sha256, file.name].join("/");
            requireThat(
                file.publish
                    && file.name.endsWith(".dmg")
                    && https(file.url)
                    && config.downloadPrefixes.some((base) => file.url === base + path),
                "invalid disk image URL",
            );
        }
        if (file.repository) {
            requireThat(
                approval.repositories?.includes(file.repository)
                    && approval.targets.some((t) => t.platform === "linux" && t.arch === file.arch)
                    && file.name.endsWith(file.repository === "apt" ? ".deb" : ".rpm"),
                "unapproved Linux package",
            );
        }
        if (file.sparkle) {
            requireThat(
                approval.sparkle
                    && typeof file.sparkleSignature === "string"
                    && file.sparkleVersion === String(approval.macBuildNumber),
                "unapproved Sparkle file",
            );
        }
        requireThat(
            typeof file.name === "string"
                && /^[A-Za-z0-9][A-Za-z0-9._+-]{0,199}$/.test(file.name)
                && !files.has(file.name)
                && integer(file.bytes, config.maxFileBytes)
                && typeof file.sha256 === "string"
                && SHA.test(file.sha256)
                && typeof file.publish === "boolean",
            "invalid or duplicate file",
        );
        files.set(file.name, file);
    }
    requireThat(
        approval.publishGithub
            ? index.files.some((file) => file.publish)
            : index.files.every((file) => !file.publish || file.installerFor),
        "GitHub assets do not match approval",
    );
    checkTargets(
        index.targets,
        config,
        ["name", "sha256", "bytes", "url", "format"],
        approval.repositories,
    );
    const targets = new Map();
    for (const target of index.targets) {
        requireThat(
            !targets.has(target.name) && files.has(target.name),
            "missing or repeated target file",
        );
        match(target, files.get(target.name), ["sha256", "bytes"]);
        const path = ["automation", approval.projectId, target.sha256, target.name].join("/");
        requireThat(
            https(target.url) && config.downloadPrefixes.some((base) => target.url === base + path),
            "untrusted download URL",
        );
        if (Object.hasOwn(target, "patches")) {
            requireThat(
                target.platform === "windows"
                    && target.format === "single_file"
                    && Array.isArray(target.patches)
                    && target.patches.length === 1,
                "unexpected patch",
            );
            const [patch] = target.patches;
            exact(patch, ["name", "baseSha256", "targetSha256", "sha256", "size", "urls"]);
            const path = ["automation", approval.projectId, patch.sha256, patch.name].join("/");
            requireThat(
                SHA.test(patch.baseSha256)
                    && SHA.test(patch.sha256)
                    && patch.targetSha256 === target.sha256
                    && patch.name === `${patch.baseSha256}_${target.sha256}.patch`
                    && integer(patch.size, target.bytes - 1)
                    && Array.isArray(patch.urls)
                    && patch.urls.length === 1
                    && config.downloadPrefixes.some((prefix) => patch.urls[0] === prefix + path),
                "invalid patch binding",
            );
        }
        if (Object.hasOwn(target, "mirrors")) {
            const mirrors = target.mirrors;
            requireThat(
                approval.mirrors === true
                    && Array.isArray(mirrors)
                    && mirrors.length > 0
                    && new Set(mirrors).size === mirrors.length
                    && mirrors.every(
                        (url) =>
                            https(url)
                            && config.downloadPrefixes.some((base) => url === base + path),
                    ),
                "untrusted mirror URL",
            );
        }
        if (target.platform === "linux") {
            for (const repo of approval.repositories ?? []) {
                requireThat(
                    index.files.filter((f) => f.repository === repo && f.arch === target.arch)
                        .length === 1,
                    "missing repository package",
                );
                checkPackage(
                    target,
                    index.files.find((f) => f.repository === repo && f.arch === target.arch),
                    approval,
                    repo,
                    config.repositories,
                );
            }
        }
        if (target.platform === "macos" && approval.sparkle) {
            requireThat(
                files.get(target.name).sparkle === true
                    && files.get(target.name).arch === target.arch,
                "missing Sparkle file",
            );
        }
        targets.set(target.name, target);
    }
    for (const file of index.files) {
        if (!Object.hasOwn(file, "installerFor")) {
            continue;
        }
        const archive = targets.get(file.installerFor);
        requireThat(
            approval.sparkle
                && archive?.platform === "macos"
                && archive.format === "zip"
                && archive.name.endsWith(".zip")
                && file.name === `${archive.name.slice(0, -4)}.dmg`
                && !targets.has(file.name)
                && !file.repository
                && !file.sparkle
                && file.publish
                && !!file.url,
            "invalid Sparkle installer pairing",
        );
    }
    requireThat(
        index.files.every((file) => file.publish || file.repository || targets.has(file.name)),
        "unused files",
    );
    return { files, targets };
}

function proofsFor(evidence, files, targets, head) {
    requireThat(evidence.length === files.size, "incomplete evidence");
    return evidence.map((entry) => {
        exact(entry, ["metadata", "token"]);
        const raw = decode(entry.metadata, "base64url", 4096);
        const metadata = json(raw);
        const target = targets.get(metadata.name);
        exact(metadata, [...FILE, ...roles(metadata), ...(target ? ["target"] : [])]);
        requireThat(
            files.has(metadata.name)
                && typeof entry.token === "string"
                && entry.token.length <= 32768,
            "invalid file evidence",
        );
        const file = files.get(metadata.name);
        requireThat(roles(metadata).length === roles(file).length, "unexpected file role");
        match(metadata, file, [...FILE, ...roles(file)]);
        if (target) {
            exact(metadata.target, [...TARGET, "format"]);
            match(metadata.target, target, [...TARGET, "format"]);
        }
        files.delete(metadata.name);
        return {
            token: entry.token,
            audience: ["apiv3", "v1", head.releaseId, head.authorizationSha256, sha256(raw)].join(
                ":",
            ),
        };
    });
}

export function checkTime({ head, approval, preparation }, config, now) {
    const start = timestamp(head.issuedAt);
    const end = timestamp(head.expiresAt);
    requireThat(
        start <= now + 30_000
            && start < end
            && end > now
            && end <= config.validUntil
            && end - start <= config.lifetimeHours * HOUR,
        "invalid channel head lifetime",
    );
    requireThat(
        start >= timestamp(approval.issuedAt)
            && (head.operation === "pause"
                || head.operation === "renew"
                || (preparation && timestamp(preparation.expiresAt) > now)
                || (start < timestamp(approval.expiresAt) && now < timestamp(approval.expiresAt))),
        "approval expired or not yet valid",
    );
}

export function validate(task, config, now = Date.now()) {
    exact(task, [
        "id",
        "approval",
        "approvalKey",
        "approvalSig",
        "head",
        "index",
        "runId",
        "runAttempt",
        "evidence",
        ...optional(task, ["baseline", "preparation", "deltaBase", "currentHead"]),
    ]);
    const { id, runId, runAttempt } = task;
    requireThat(
        typeof id === "string"
            && UUID.test(id)
            && integer(runId)
            && integer(runAttempt)
            && Array.isArray(task.evidence),
        "invalid task",
    );
    const bytes = decode(task.head, "base64url", 2048);
    pae(HEAD, bytes);
    const head = json(bytes);
    exact(head, [
        ...SERIES,
        "sequence",
        "operation",
        "releaseId",
        "authorizationSha256",
        "issuedAt",
        "expiresAt",
        "index",
    ]);
    match(head, config.scope, SERIES);
    exact(head.index, ["sha256", "bytes"]);
    requireThat(
        head.releaseId === id
            && integer(head.sequence)
            && ["publish", "renew", "pause", "prepare"].includes(head.operation),
        "invalid channel head",
    );
    let current;
    if (Object.hasOwn(task, "currentHead")) {
        const active = verifyEnvelope(task.currentHead, HEAD, config.policy.keys);
        match(active, head, SERIES);
        requireThat(
            integer(active.sequence)
                && active.sequence < head.sequence
                && ["publish", "renew", "pause"].includes(active.operation),
            "invalid active channel head",
        );
        current = {
            sequence: active.sequence,
            digest: sha256(decode(task.currentHead.payload, "base64", 2048)),
            signature: task.currentHead.signatures.find((s) => s.keyid === config.keyid).sig,
        };
    }
    const approval = checkApproval(
        task,
        config,
        decode(task.approval, "base64url", 512 * 1024),
        head,
    );
    const distribution = !!(
        approval.publishGithub
        || approval.repositories?.length
        || approval.sparkle
        || approval.mirrors
    );
    let preparation;
    if (head.operation === "publish" && distribution) {
        requireThat(task.preparation, "missing signed preparation");
        preparation = verifyEnvelope(task.preparation, HEAD, config.policy.keys);
        match(preparation, head, [...SERIES, "releaseId", "authorizationSha256"]);
        match(preparation.index, head.index, ["bytes", "sha256"]);
        requireThat(
            preparation.operation === "prepare"
                && preparation.sequence < head.sequence
                && timestamp(preparation.issuedAt) <= timestamp(head.issuedAt)
                && timestamp(preparation.expiresAt) > now,
            "invalid preparation for publication",
        );
    } else {
        requireThat(
            !task.preparation && (head.operation !== "prepare" || distribution),
            "unexpected preparation",
        );
    }
    const build = head.operation === "prepare" || (head.operation === "publish" && !preparation);
    if (build && approval.baselineRelease) {
        requireThat(task.baseline, "missing stable release evidence");
        const raw = decode(task.baseline.index, "base64url", 1024 * 1024);
        const prior = json(raw);
        const policy = config.policies.find((p) => p.channelId === prior.channelId);
        requireThat(
            policy && policy.channelId !== approval.channelId,
            "missing delegated baseline",
        );
        const signed = verifyEnvelope(task.baseline.head, HEAD, policy.keys);
        match(signed, policy, SERIES);
        match(prior, signed, SCOPE);
        match(prior, approval, ["orgId", "project", "projectId", "repositoryId", "versionCode"]);
        requireThat(
            ["publish", "renew"].includes(signed.operation)
                && timestamp(signed.expiresAt) > now
                && signed.releaseId === approval.baselineRelease
                && signed.index.sha256 === sha256(raw)
                && prior.releaseId === approval.baselineRelease
                && /^\d+\.\d+\.\d+$/.test(prior.version)
                && approval.version
                    === scheduledVersion(config.schedule, prior.version, approval.commit),
            "invalid stable baseline",
        );
    }
    checkTime({ head, approval, preparation }, config, now);
    const indexBytes = decode(task.index, "base64url", 1024 * 1024);
    requireThat(
        indexBytes.length === head.index.bytes && sha256(indexBytes) === head.index.sha256,
        "invalid release index digest",
    );
    const index = json(indexBytes);
    const { files, targets } = checkIndex(index, config, approval);
    if (build && index.targets.some((t) => t.patches)) {
        requireThat(task.deltaBase, "missing patch base");
        const prior = verifyEnvelope(task.deltaBase.head, HEAD, config.policy.keys);
        match(prior, head, SERIES);
        const raw = decode(task.deltaBase.index, "base64url", 1024 * 1024);
        const old = json(raw);
        match(old, index, [...SCOPE, "repositoryId"]);
        requireThat(
            ["publish", "renew"].includes(prior.operation)
                && prior.sequence < head.sequence
                && prior.index.sha256 === sha256(raw)
                && prior.index.bytes === raw.length
                && prior.releaseId === old.releaseId,
            "invalid previous index",
        );
        for (const target of index.targets.filter((t) => t.patches)) {
            const base = old.targets.find((t) => targetName(t) === targetName(target));
            requireThat(
                base
                    && base.format === target.format
                    && base.sha256 === target.patches[0].baseSha256,
                "wrong patch base",
            );
        }
    }
    const proofs = build ? proofsFor(task.evidence, files, targets, head) : [];
    return {
        id,
        runId,
        runAttempt,
        head,
        current,
        preparation,
        bytes,
        digest: sha256(bytes),
        approval,
        index,
        proofs,
    };
}
