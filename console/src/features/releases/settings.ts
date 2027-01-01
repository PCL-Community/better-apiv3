import { queryOptions } from "@tanstack/react-query";

import { apiFetch } from "@/api/client";
import type { Payload } from "@/api/contract";
import { ApiClientError } from "@/api/errors";
import { projectKey } from "@/app/query-client";
import { actionSignal } from "@/app/session-events";
import type { ProjectScope } from "@/features/projects/queries";
import { confirmAction } from "@/features/security/confirmation";

import { channelChanges } from "./changes";
import type { AutomationSettings, BuildProfile, Channel, Policy, Settings, Target } from "./model";

export type { BuildProfile } from "./model";

export function releaseOptions(scope: ProjectScope) {
    return queryOptions({
        queryKey: [...projectKey(scope), "release-settings"],
        queryFn: ({ signal }) => readReleaseSettings(scope.projectId, signal),
        staleTime: 0,
    });
}

export function readReleaseSettings(project: string, signal: AbortSignal) {
    return apiFetch<Settings>(`/control/projects/${project}/release-settings`, { signal });
}

function targetIds(settings: Settings, targets: Target[]) {
    return settings.targets
        .filter((item) =>
            targets.some(
                (t) =>
                    t.arch === item.arch
                    && t.platform === item.platform
                    && t.packageFormat === item.packageFormat,
            ),
        )
        .map((item) => item.id);
}

export function buildProfile(settings: Settings): BuildProfile | null {
    const source = settings.source;

    if (!source) {
        return null;
    }

    const { platforms, build, channels, sparkle } = source.descriptor;
    const targets = Object.entries(platforms).flatMap(([platform, p]) =>
        p.architectures.map((arch) => ({ platform, arch, packageFormat: p.direct })),
    );
    const linux = platforms.linux?.packages ?? [];

    return {
        ...build,
        repository: source.repository,
        repositoryId: source.repositoryId,
        ref: source.branch,
        github: source.github,
        sparkle,
        commit: source.commit,
        baseline: source.baseline,
        targetIds: targetIds(settings, targets),
        repositories: [
            ...(linux.includes("deb") ? ["apt" as const] : []),
            ...(linux.includes("rpm") ? ["rpm" as const] : []),
        ],
        channels,
        followUpInputs: source.followUpInputs,
    };
}

function configuration(settings: Settings, c: Channel): AutomationSettings | null {
    const source = settings.source;
    const p = c.policy;

    if (!source || !p) {
        return null;
    }

    const build = source.descriptor.build;
    const rule = source.descriptor.channels[c.slug];

    const keys = c.keys.filter((k) => k.epoch === p.epoch).map((k) => k.key);
    const devices = settings.devices.filter((d) => d.channels.includes(c.id));

    return {
        epoch: p.epoch,
        policyVersion: p.policyVersion,
        lifetimeHours: p.lifetimeHours,
        renewHours: p.renewHours,
        keys,
        signerTokenHashes: keys.map((key) => c.hashes?.[key.keyid] ?? ""),
        approvalKeys: devices.map((device) => device.spki),
        targetIds: targetIds(settings, p.targets),
        enabled: p.enabled,
        repository: source.repository,
        repositoryId: source.repositoryId,
        ref: source.branch,
        workflow: build.workflow,
        reusableWorkflows: build.reusableWorkflows,
        baseline: source.baseline,
        versionRule: rule === "stable" ? "semver" : rule === "beta" ? "beta" : c.versionRule,
        repositories: p.repositories,
        sparkle: p.sparkle,
        mirrors: p.mirrors,
        retention: p.retention,
        schedule: p.schedule
            ? {
                  ...p.schedule,
                  versionFile: build.versionFile,
                  basePointer: build.basePointer,
                  codePointer: build.codePointer,
              }
            : null,
        github: p.github
            ? {
                  prerelease: p.prerelease,
                  followUps: Object.entries(p.followUps).map(([workflow, inputs]) => ({
                      workflow,
                      inputs,
                  })),
              }
            : null,
    };
}

export function channelSettings(settings: Settings, project: string, id?: string) {
    return settings.channels
        .filter((c) => !id || c.id === id)
        .map((c) => ({
            projectRevision: settings.revision,
            members: settings.members,
            actor: settings.githubId,
            projectId: project,
            deviceOwners: Object.fromEntries(settings.devices.map((d) => [d.spki, d.githubId])),
            deviceFingerprints: Object.fromEntries(
                settings.devices.map((d) => [d.spki, d.fingerprint]),
            ),
            channelId: c.id,
            delegation: settings.trust?.channels[c.id],
            staleSparkle: settings.trust?.staleSparkleChannels.includes(c.id) ?? false,
            channel: c.slug,
            name: c.name,
            settings: configuration(settings, c),
            busy: c.busy,
            disableBlocked: c.busy,
            revision: c.revision,
            nextCheck: c.nextAt ? new Date(c.nextAt) : null,
            lastError: c.scheduleError,
            lastCommit: c.lastCommit,
            orgId: settings.orgId,
            project: settings.project,
        }));
}

export function publicationChannels(settings: Settings) {
    return settings.channels.flatMap((c) =>
        c.policy
            ? [
                  {
                      id: c.id,
                      name: c.name,
                      busy: c.busy,
                      enabled: c.policy.enabled,
                      scheduled: !!c.policy.schedule,
                      repository: settings.source?.repository ?? "",
                      ref: settings.source?.branch ?? "",
                      lastError: c.scheduleError,
                      nextCheck: c.nextAt ? new Date(c.nextAt) : null,
                  },
              ]
            : [],
    );
}

export function delegationInfo({ trust, channels }: Settings) {
    return trust
        ? {
              revision: trust.revision,
              expiresAt: trust.expiresAt,
              fingerprints: trust.pins,
              staleSparkleChannels: channels
                  .filter((c) => trust.staleSparkleChannels.includes(c.id))
                  .map(({ id, name }) => ({ id, name })),
          }
        : null;
}

export function currentUpdates(settings: Settings) {
    return settings.heads.map((head) => ({
        ...head,
        publishedAt: date(head.publishedAt),
    }));
}

export function settingsFor(settings: Settings, project: string) {
    return {
        channels: channelSettings(settings, project),
        policies: settings.policies ?? [],
        delegation: delegationInfo(settings),
    };
}

export async function saveChannel(
    view: Awaited<ReturnType<typeof channelSettings>>[number],
    config: AutomationSettings,
    owners: Record<string, number>,
    signal = actionSignal(),
) {
    const { projectId: project, channelId: channel } = view;
    const settings = await readReleaseSettings(project, signal);
    const selected = settings.channels.find((c) => c.id === channel);

    if (
        settings.revision !== view.projectRevision
        || (selected && selected.revision !== view.revision)
    ) {
        throw new ApiClientError(409, "ROW_VERSION_CONFLICT", "Channel settings changed");
    }

    if (!selected) {
        throw new ApiClientError(404, "CHANNEL_NOT_FOUND", "Channel not found");
    }

    const targets = settings.targets
        .filter((t) => config.targetIds.includes(t.id))
        .map(({ platform, arch, packageFormat }) => ({ platform, arch, packageFormat }));
    const keys = config.keys.map(({ algorithm, spkiBase64 }, index) => ({
        algorithm,
        spkiBase64,
        tokenDigest: config.signerTokenHashes[index],
    }));

    const devices = config.approvalKeys.map((spki) => ({
        spki,
        githubId:
            settings.devices.find((d) => d.spki === spki)?.githubId
            ?? owners[spki]
            ?? settings.githubId,
    }));

    const followUps = Object.fromEntries(
        (config.github?.followUps ?? []).map((f) => [f.workflow, f.inputs]),
    );

    if (
        targets.length !== config.targetIds.length
        || Object.keys(followUps).length !== (config.github?.followUps.length ?? 0)
    ) {
        throw new ApiClientError(400, "BUILD_PROFILE_INVALID", "Invalid channel configuration");
    }

    const policy: Policy = {
        enabled: config.enabled,
        epoch: config.epoch,
        policyVersion: config.policyVersion,
        lifetimeHours: config.lifetimeHours,
        renewHours: config.renewHours,
        retention: config.retention ?? selected.policy?.retention ?? 30,
        targets,
        repositories: config.repositories ?? [],
        sparkle: !!config.sparkle,
        mirrors: !!config.mirrors,
        github: !!config.github,
        prerelease: !!config.github?.prerelease,
        followUps,
        schedule: config.schedule
            ? {
                  cron: config.schedule.cron,
                  timezone: config.schedule.timezone,
                  suffix: config.schedule.suffix,
              }
            : null,
    };

    const edit: Payload<"editReleaseSettings">["edit"] = {
        kind: "channel",
        settings: {
            channel,
            revision: selected.revision,
            projectRevision: settings.revision,
            versionRule: config.versionRule ?? "custom",
            policy,
            keys,
            devices,
        },
    };

    await confirmAction<"editReleaseSettings">(
        `/control/projects/${project}/release-settings`,
        { edit },
        {
            action: "policy",
            labels: [selected.name, config.repository],
            changes: await channelChanges(
                selected,
                policy,
                config,
                settings.devices.filter((device) => device.channels.includes(channel)),
                devices,
            ),
        },
        signal,
    );
}

function date(value: string | null) {
    return value ? new Date(value) : null;
}
