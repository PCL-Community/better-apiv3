import type { ConfirmationChange } from "@/lib/api";
import { fingerprint } from "@/lib/key-fingerprint";
import type { Channel, Device, Policy, Source } from "./release-model";
import type { AutomationSettings } from "./types";

type Value = string | number | boolean | null | undefined;
type Comparison = [ConfirmationChange["field"], Value, Value];

export function differences(...fields: Comparison[]): ConfirmationChange[] {
    return fields.flatMap(([field, before, after]) => {
        const from = before?.toString() || undefined;
        const to = after?.toString() || undefined;
        return from === to ? [] : [{ field, before: from, after: to }];
    });
}

function channelRules(source: Source) {
    return Object.entries(source.descriptor.channels)
        .map(([channel, rule]) => `${channel} (${rule})`)
        .sort()
        .join(", ");
}

export function repositoryChanges(previous: Source | null, next: Source, channels: string[]) {
    const old = previous?.descriptor.build;
    const build = next.descriptor.build;
    const changes = differences(
        ["disableChannels", undefined, channels.join(", ")],
        ["repository", previous?.repository, next.repository],
        ["branch", previous?.branch, next.branch],
        ["workflow", old?.workflow, build.workflow],
        ["reusable", old?.reusableWorkflows.join(", "), build.reusableWorkflows.join(", ")],
        ["github", previous?.github, next.github],
        ["followUps", old?.followUps.join(", "), build.followUps.join(", ")],
    );
    if (!previous || !old) {
        return changes;
    }

    const modified = Object.keys(next.workflows).filter(
        (file) =>
            Object.hasOwn(previous.workflows, file)
            && previous.workflows[file] !== next.workflows[file],
    );
    return changes.concat(
        differences(
            ["workflowContents", undefined, modified.sort().join(", ")],
            ["repositoryId", previous.repositoryId, next.repositoryId],
            ["ownerId", previous.ownerId, next.ownerId],
            ["channelRules", channelRules(previous), channelRules(next)],
            ["versionFile", old.versionFile, build.versionFile],
            ["basePointer", old.basePointer, build.basePointer],
            ["codePointer", old.codePointer, build.codePointer],
        ),
    );
}

function targetList(policy: Policy | null) {
    return policy?.targets
        .map((t) => `${t.platform} ${t.arch} (${t.packageFormat})`)
        .sort()
        .join(", ");
}

function workflows(before: Policy["followUps"], after: Policy["followUps"]) {
    const changes = differences([
        "followUps",
        Object.keys(before).sort().join(", "),
        Object.keys(after).sort().join(", "),
    ]);
    for (const name of Object.keys(after)) {
        if (!Object.hasOwn(before, name)) {
            continue;
        }
        const fields = new Set([...Object.keys(before[name]), ...Object.keys(after[name])]);
        const changed = [...fields].filter((key) => before[name][key] !== after[name][key]);
        if (changed.length) {
            changes.push({ field: "workflowInputs", after: `${name} (${changed.join(", ")})` });
        }
    }
    return changes;
}

type Assignment = Pick<Device, "spki" | "githubId">;

export async function channelChanges(
    channel: Channel,
    policy: Policy,
    config: AutomationSettings,
    assigned: Device[],
    requested: Assignment[],
) {
    const old = channel.policy;
    const changes = differences(
        ["status", old?.enabled, policy.enabled],
        ["versionRule", channel.versionRule, config.versionRule ?? "custom"],
        ["targets", targetList(old), targetList(policy)],
        [
            "repositories",
            old?.repositories.toSorted().join(", ").toUpperCase(),
            policy.repositories.toSorted().join(", ").toUpperCase(),
        ],
        ["sparkle", old?.sparkle, policy.sparkle],
        ["mirrors", old?.mirrors, policy.mirrors],
        ["github", old?.github, policy.github],
        ["prerelease", old?.prerelease, policy.prerelease],
        ["cron", old?.schedule?.cron, policy.schedule?.cron],
        ["timezone", old?.schedule?.timezone, policy.schedule?.timezone],
        ["suffix", old?.schedule?.suffix, policy.schedule?.suffix],
        ["retention", old?.retention, policy.retention],
        ["epoch", old?.epoch, policy.epoch],
        ["policyVersion", old?.policyVersion, policy.policyVersion],
        ["lifetimeHours", old?.lifetimeHours, policy.lifetimeHours],
        ["renewHours", old?.renewHours, policy.renewHours],
    );
    changes.push(...workflows(old?.followUps ?? {}, policy.followUps));

    for (const [i, key] of config.keys.entries()) {
        const saved = channel.keys.find(
            (item) => item.epoch === old?.epoch && item.key.algorithm === key.algorithm,
        )?.key;
        if (key.keyid !== saved?.keyid) {
            changes.push({ field: "key", before: saved?.keyid, after: key.keyid });
        } else if (channel.hashes?.[key.keyid] !== config.signerTokenHashes[i]) {
            changes.push({ field: "signerToken", after: key.algorithm });
        }
    }

    const before = new Map(assigned.map((device) => [device.spki, device]));
    const after = new Map(requested.map((device) => [device.spki, device]));
    for (const spki of new Set([...before.keys(), ...after.keys()])) {
        const from = before.get(spki);
        const to = after.get(spki);
        if (from?.githubId !== to?.githubId) {
            const digest = from?.fingerprint ?? (await fingerprint(spki));
            changes.push({
                field: "devices",
                before: from && `GitHub #${from.githubId} (${digest})`,
                after: to && `GitHub #${to.githubId} (${digest})`,
            });
        }
    }

    return changes;
}
