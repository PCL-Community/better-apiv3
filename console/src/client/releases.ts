import type { Payload } from "./contract";
import type { Read } from "./queries";
import { actionSignal, ApiClientError, confirmAction } from "@/lib/api";
import type { AutomationSettings } from "./types";
import { viewState } from "./release-model";
import { channelChanges } from "./changes";
import type {
    State,
    BuildProfile,
    Channel,
    History,
    Job,
    Note,
    Plan,
    Policy,
    ReleaseDraft,
    Settings,
    Target,
} from "./release-model";

export type { BuildProfile } from "./release-model";

export function releaseSettings(read: Read, project: string) {
    return read<Settings>(`/control/projects/${project}/release-settings`);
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

export async function getBuildProfile(read: Read, project: string) {
    return buildProfile(await releaseSettings(read, project));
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

export async function channelSettings(read: Read, project: string, id?: string) {
    const settings = await releaseSettings(read, project);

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

export async function hasChannelAutomation(read: Read, project: string, id: string) {
    return !!(await releaseSettings(read, project)).channels.find((c) => c.id === id)?.policy;
}

export async function publicationChannels(read: Read, project: string) {
    const settings = await releaseSettings(read, project);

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

export async function projectPolicies(read: Read, project: string) {
    return (await releaseSettings(read, project)).policies ?? [];
}

export async function delegationInfo(read: Read, project: string) {
    const { trust, channels } = await releaseSettings(read, project);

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

export async function currentUpdates(read: Read, project: string) {
    return (await releaseSettings(read, project)).heads.map((head) => ({
        ...head,
        publishedAt: date(head.publishedAt),
    }));
}

export async function settingsFor(read: Read, project: string) {
    const [channels, policies, delegation] = await Promise.all([
        channelSettings(read, project),
        projectPolicies(read, project),
        delegationInfo(read, project),
    ]);

    return { channels, policies, delegation };
}

export async function saveChannel(
    read: Read,
    view: Awaited<ReturnType<typeof channelSettings>>[number],
    config: AutomationSettings,
    owners: Record<string, number>,
    signal = actionSignal(),
) {
    const { projectId: project, channelId: channel } = view;
    const settings = await releaseSettings(read, project);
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

    await confirmAction(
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

type RawPlan = Omit<
    Plan,
    | "state"
    | "createdAt"
    | "publishedAt"
    | "followUpAt"
    | "githubPublishedAt"
    | "versionCommit"
    | "buildNumber"
    | "operation"
    | "activating"
    | "recovery"
> & {
    state: State;
    stage: State | null;
    action: "publish" | "renew" | "pause";
    attempt: number;
    scheduled: boolean;
    createdAt: string;
    publishedAt: string | null;
    followUpAt: string | null;
    githubPublishedAt: string | null;
};

type Page = {
    plans: RawPlan[];
    drafts: (Omit<ReleaseDraft, "createdAt" | "updatedAt"> & {
        createdAt: string;
        updatedAt: string;
    })[];
    next: string | null;
};

type Detail = {
    plan: RawPlan | null;
    detail: {
        notes: Note[];
        assets: { name: string; size: number; sha256: string; download: boolean }[];
        history: (Omit<History, "recordedAt" | "state"> & { recordedAt: string; state: State })[];
        destinations: Job[];
        mirrorState: Job["state"] | null;
    };
};

function date(value: string | null) {
    return value ? new Date(value) : null;
}

function planView(row: RawPlan): Plan {
    const stage = row.stage ?? row.state;

    return {
        ...row,
        state: viewState(row.state),
        createdAt: new Date(row.createdAt),
        publishedAt: date(row.publishedAt),
        githubPublishedAt: date(row.githubPublishedAt),
        followUpAt: date(row.followUpAt),
        versionCommit: row.scheduled ? row.commit : null,
        buildNumber: row.attempt,
        operation: row.action === "publish" ? (stage === "signing" ? "prepare" : null) : row.action,
        activating: stage === "activating",
        recovery: row.state === "uncertain",
    };
}

function planDetail(read: Read, project: string, id: string) {
    return read<Detail>(`/control/projects/${project}/plans/${id}`);
}

export async function releasePlans(
    read: Read,
    project: string,
    filter: { channelId?: string; id?: string; limit?: number } = {},
): Promise<Plan[]> {
    if (filter.id) {
        const { plan } = await planDetail(read, project, filter.id);

        return plan ? [planView(plan)] : [];
    }

    const plans: Plan[] = [];
    const base = `/control/projects/${project}/plans`;
    let path = base;

    while (path) {
        const page = await read<Page>(path);

        for (const row of page.plans) {
            if (filter.channelId && row.channelId !== filter.channelId) {
                continue;
            }

            plans.push(planView(row));

            if (filter.limit && plans.length >= filter.limit) {
                return plans;
            }
        }

        path = page.next ? `${base}?after=${page.next}` : "";
    }

    return plans;
}

export async function draftsFor(read: Read, project: string, id?: string): Promise<ReleaseDraft[]> {
    const { drafts } = await read<Page>(`/control/projects/${project}/plans`);

    return drafts
        .filter((d) => !id || d.id === id)
        .map((d) => ({ ...d, createdAt: new Date(d.createdAt), updatedAt: new Date(d.updatedAt) }));
}

export async function publicationFiles(read: Read, project: string, id: string) {
    const [{ detail }, settings] = await Promise.all([
        planDetail(read, project, id),
        releaseSettings(read, project),
    ]);

    return detail.assets.map((f) => ({
        ...f,
        objectKey: f.download
            ? `v3/${settings.organization}/${settings.project}/objects/${f.sha256}/${encodeURIComponent(f.name)}`
            : null,
    }));
}

export async function listDistributionJobs(read: Read, project: string, id: string) {
    const { detail, plan } = await planDetail(read, project, id);
    const jobs = [...detail.destinations];

    if (plan?.mirrors && detail.mirrorState) {
        jobs.push({
            destination: "mirrors",
            arch: null,
            state: detail.mirrorState,
            error: null,
            publicationId: null,
            withdrawn: false,
        });
    }

    return jobs;
}

export async function listReleaseNotes(read: Read, project: string, id: string) {
    return (await planDetail(read, project, id)).detail.notes;
}

export async function publicationHistory(
    read: Read,
    project: string,
    id: string,
): Promise<History[]> {
    const { detail } = await planDetail(read, project, id);

    return detail.history.map((e) => ({
        ...e,
        state: viewState(e.state),
        recordedAt: new Date(e.recordedAt),
    }));
}
