import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { validateDevice } from "./device.mjs";
import {
    exact,
    integer,
    load,
    match,
    pair,
    POLICY,
    publicKey,
    requireThat,
    SERIES,
    SHA,
    sha256,
    slug,
    timestamp,
    validatePolicies,
    verifyEnvelope,
} from "./protocol.mjs";

export const TARGET = ["platform", "arch", "packageFormat"];
export const targetName = (target) => TARGET.map((key) => target[key]).join("/");
export const HOUR = 3_600_000;
const workflow = (name) =>
    typeof name === "string" && name.length <= 128 && /^[\w-]+\.ya?ml$/.test(name);
const pointer = (value) =>
    typeof value === "string"
    && value.length <= 128
    && value.startsWith("/")
    && value.isWellFormed()
    && !/~(?![01])/.test(value);

export function scheduledVersion(schedule, base, commit) {
    requireThat(typeof base === "string" && /^\d+\.\d+\.\d+$/.test(base), "invalid source version");
    return `${base}-${schedule.suffix}.${commit.slice(0, 12)}`;
}

export function https(url) {
    const parsed = new URL(url);
    return (
        typeof url === "string"
        && parsed.protocol === "https:"
        && parsed.href === url
        && !parsed.username
        && !parsed.password
        && !/[?#%\\]/.test(url)
    );
}

export function readToken(path) {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
        const info = fstatSync(fd);
        // noinspection JSBitwiseOperatorUsage
        requireThat(
            info.isFile()
                && info.size <= 4096
                && !(info.mode & 0o077)
                && (info.uid === process.geteuid() || info.uid === 0),
            "unsafe secret file",
        );
        const token = readFileSync(fd, "utf8").replace(/\n$/, "");
        requireThat(/^[\x21-\x7e]{20,4096}$/.test(token), "invalid token");
        return token;
    } finally {
        closeSync(fd);
    }
}

function verifyDelegation(roots, bundle, config, now) {
    exact(bundle, ["roots", "delegation"]);
    pair(roots);
    pair(bundle.roots);
    requireThat(
        roots.every((key) => bundle.roots.some((k) => key.keyid === k.keyid)),
        "untrusted delegation roots",
    );
    const data = verifyEnvelope(bundle.delegation, POLICY, roots);
    validatePolicies(data, roots, now);
    const policy = data.policies.find((p) => p.channelId === config.scope.channelId);
    requireThat(policy, "channel has no delegation");
    return {
        policy,
        policies: data.policies,
        validUntil: timestamp(data.expiresAt),
        delegationRevision: data.revision ?? 1,
        delegationHash: sha256(bundle.delegation.payload),
    };
}

function channelDelegation(data, config) {
    match(data.policy, config.scope, SERIES);
    const key = data.policy.keys.find((record) => record.keyid === config.keyid);
    requireThat(key, "key not delegated to channel");
    return { ...data, key };
}

export function authorize(roots, bundle, config, now) {
    return channelDelegation(verifyDelegation(roots, bundle, config, now), config);
}

export function checkRefresh(current, next) {
    requireThat(
        next.delegationRevision > current.delegationRevision
            || (next.delegationRevision === current.delegationRevision
                && next.delegationHash === current.delegationHash),
        "delegation rollback or conflicting revision",
    );
    requireThat(
        next.policy.epoch >= current.policy.epoch
            && next.policy.policyVersion >= current.policy.policyVersion,
        "channel policy rollback",
    );
    requireThat(
        next.policy.epoch > current.policy.epoch
            || next.policy.keys.every((k) => current.policy.keys.some((p) => p.keyid === k.keyid)),
        "delegation cannot change pinned keys",
    );
}

export function configure(raw, roots, bundle, now = Date.now()) {
    const config = {
        lifetimeHours: 168,
        renewHours: 72,
        pollSeconds: 15,
        repositories: {},
        approvalHours: 2,
        maxFileBytes: 2 ** 31,
        minIntervalHours: 6,
        ...raw,
    };
    exact(config, [
        "base",
        "apiTokenFile",
        "githubTokenFile",
        "stateFile",
        "rootsFile",
        "delegationFile",
        "scope",
        "keyid",
        "device",
        "repository",
        "repositoryId",
        "repositoryOwnerId",
        "ref",
        "workflow",
        "workflowSha256",
        "reusableWorkflows",
        "targets",
        "downloadPrefixes",
        "approvalKeys",
        "publishGithub",
        "schedule",
        "lifetimeHours",
        "renewHours",
        "pollSeconds",
        "approvalHours",
        "maxFileBytes",
        "minIntervalHours",
        "repositories",
    ]);
    exact(config.scope, SERIES);
    validateDevice(config.device);
    requireThat(
        https(config.base)
            && !config.base.endsWith("/")
            && [
                config.apiTokenFile,
                config.githubTokenFile,
                config.stateFile,
                config.rootsFile,
                config.delegationFile,
            ].every(isAbsolute),
        "invalid local settings",
    );
    const delegation = authorize(roots, bundle, config, now);
    requireThat(
        integer(config.lifetimeHours, 168)
            && integer(config.renewHours, config.lifetimeHours - 1)
            && integer(config.pollSeconds, 3600)
            && integer(config.approvalHours, 72)
            && integer(config.maxFileBytes)
            && integer(config.minIntervalHours, 24 * 31),
        "invalid limits",
    );

    requireThat(
        typeof config.repository === "string"
            && /^[a-zA-Z0-9-]+\/[a-zA-Z0-9_.-]+$/.test(config.repository)
            && ![".", ".."].includes(config.repository.split("/")[1])
            && integer(config.repositoryId)
            && integer(config.repositoryOwnerId)
            && typeof config.ref === "string"
            && /^\w[\w./-]{0,120}$/.test(config.ref)
            && !config.ref.includes("..")
            && workflow(config.workflow)
            && typeof config.workflowSha256 === "string"
            && SHA.test(config.workflowSha256)
            && Array.isArray(config.reusableWorkflows)
            && config.reusableWorkflows.length <= 16,
        "invalid workflow",
    );
    const workflows = new Map([[config.workflow, config.workflowSha256]]);
    for (const entry of config.reusableWorkflows) {
        exact(entry, ["workflow", "sha256"]);
        requireThat(
            workflow(entry.workflow)
                && !workflows.has(entry.workflow)
                && typeof entry.sha256 === "string"
                && SHA.test(entry.sha256),
            "invalid workflow pin",
        );
        workflows.set(entry.workflow, entry.sha256);
    }

    requireThat(
        Array.isArray(config.targets)
            && integer(config.targets.length, 64)
            && Array.isArray(config.downloadPrefixes)
            && config.downloadPrefixes.length > 0
            && config.downloadPrefixes.every((url) => https(url) && url.endsWith("/")),
        "invalid download policy",
    );
    const targets = new Map();
    for (const target of config.targets) {
        exact(target, [...TARGET, "format"]);
        requireThat(
            TARGET.every((k) => slug(target[k]))
                && !targets.has(targetName(target))
                && ["single_file", "zip", "tar_gz"].includes(target.format),
            "invalid or duplicate target",
        );
        targets.set(targetName(target), target.format);
    }
    requireThat(
        Array.isArray(config.approvalKeys)
            && config.approvalKeys.length <= 64
            && typeof config.publishGithub === "boolean",
        "invalid approval policy",
    );
    for (const spki of config.approvalKeys) {
        const key = publicKey(spki);
        requireThat(
            key.asymmetricKeyType === "ec" && key.asymmetricKeyDetails.namedCurve === "prime256v1",
            "P-256 approval key required",
        );
    }
    const schedule = config.schedule;
    if (schedule !== null) {
        exact(schedule, ["versionFile", "basePointer", "codePointer", "suffix"]);
        requireThat(
            !config.publishGithub
                && typeof schedule.versionFile === "string"
                && /^[a-zA-Z0-9._/-]{1,256}$/.test(schedule.versionFile)
                && schedule.versionFile
                    .split("/")
                    .every((part) => part && part !== "." && part !== "..")
                && pointer(schedule.basePointer)
                && pointer(schedule.codePointer)
                && schedule.basePointer !== schedule.codePointer
                && slug(schedule.suffix),
            "invalid schedule",
        );
    } else {
        requireThat(config.approvalKeys.length, "no trusted approvers");
    }
    const pin = sha256(
        JSON.stringify([
            delegation.policy.keys.map((k) => k.keyid).sort(),
            roots.map((k) => k.keyid).sort(),
            config.repositoryId,
            config.repository,
            config.repositoryOwnerId,
            config.ref,
            config.workflow,
            [...workflows].sort(),
            [...targets].sort(),
            config.downloadPrefixes.toSorted(),
            config.repositories,
            config.approvalKeys.toSorted(),
            schedule && [schedule.versionFile, schedule.basePointer, schedule.codePointer],
            schedule?.suffix,
            config.publishGithub,
            config.lifetimeHours,
            config.renewHours,
            config.approvalHours,
            config.maxFileBytes,
            config.minIntervalHours,
        ]),
    );
    return { ...config, ...delegation, workflows, targets, pin };
}

export function delegationCache(config) {
    return `${config.stateFile}.delegation.${config.scope.epoch}.${config.scope.policyVersion}`;
}

export function loadConfig(path, now = Date.now()) {
    const config = load(path);
    const roots = load(config.rootsFile);
    const local = configure(config, roots, load(config.delegationFile), 0);
    let saved;
    try {
        saved = load(delegationCache(local));
    } catch (error) {
        if (error.code !== "ENOENT") {
            throw error;
        }
    }
    if (saved !== undefined) {
        const cached = verifyDelegation(roots, saved, config, 0);
        if (cached.delegationRevision < local.delegationRevision) {
            checkRefresh(cached, local);
        } else {
            checkRefresh(local, cached);
            Object.assign(local, channelDelegation(cached, config));
        }
    }
    requireThat(local.validUntil > now, "invalid or expired policy");
    return local;
}
