import type { ResultOf, Schema } from "./contract";
import type { AutomationSettings } from "./types";
import type { Delivery } from "./distribution-model";

export type State =
    Plan["state"] | "activating" | "preparing" | "mirroring" | "distributing" | "uncertain";

export function viewState(state: State): Plan["state"] {
    switch (state) {
        case "uncertain":
            return "failed";
        case "activating":
        case "preparing":
            return "signing";
        case "mirroring":
        case "distributing":
            return "releasing";
        default:
            return state;
    }
}

type FollowUpInputs = Record<string, Input>;

type FollowUp = {
    workflow: string;
    state: "waiting" | "running" | "failed" | "completed" | "skipped";
    runId?: number;
    error?: string;
};

export type Authorities = Array<{
    sparkleKeys?: Array<{ scheme: string; keyId: string; spkiBase64: string }> | undefined;
    projectId: string;
    payloadType: string;
    epoch: number;
    policyVersion: number;
    keys: Array<{
        keyid: string;
        algorithm: "ml-dsa-87" | "rsa-4096-pss-sha512";
        spkiBase64: string;
    }>;
    channelId: string;
    orgId: string;
    project: string;
    channel: string;
}>;

export type BuildProfile = {
    workflow: string;
    reusableWorkflows: Array<string>;
    versionFile: string;
    basePointer: string;
    codePointer: string;
    followUps?: Array<string> | undefined;
} & {
    followUpInputs?: Record<string, FollowUpInputs> | undefined;
    repository: string;
    repositoryId: number;
    ref: string;
    github: boolean;
    sparkle: boolean;
    commit: string;
    baseline: { base: string; code: number };
    targetIds: Array<string>;
    repositories: Array<"rpm" | "apt">;
    channels: Record<string, "stable" | "beta" | "nightly">;
};

export type Target = Schema["ResultBuildTarget"];
export type Input = Schema["ResultInput"];
export type Source = ResultOf<"inspectRepository">;
export type Policy = Schema["ResultPolicy"];

export type Channel = {
    id: string;
    name: string;
    slug: string;
    policy: Policy | null;
    delivery?: Delivery;
    revision: number;
    keys: { epoch: number; key: AutomationSettings["keys"][number] }[];
    versionRule: NonNullable<AutomationSettings["versionRule"]>;
    busy: boolean;
    hashes: Record<string, string> | null;
    lastCommit: string | null;
    nextAt: string | null;
    scheduleError: string | null;
};

export type Device = {
    id: string;
    name: string;
    fingerprint: string;
    own: boolean;
    spki: string;
    githubId: number;
    channels: string[];
    login: string;
};

export type Settings = {
    orgId: string;
    organization: string;
    project: string;
    targets: (Target & { id: string })[];
    members: { id: number; login: string }[];
    heads: {
        channelId: string;
        releaseId: string;
        paused: boolean;
        version: string;
        publishedAt: string | null;
    }[];
    policies?: Authorities;
    policyError?: string;
    trust: {
        digest: string;
        revision: number;
        expiresAt: string;
        pins: string[];
        staleSparkleChannels: string[];
        channels: Record<string, { epoch: number; policyVersion: number; sparkle: boolean }>;
    } | null;
    revision: number;
    source: Source | null;
    sourceRevision: number;
    channels: Channel[];
    devices: Device[];
    mirrors: boolean;
    repositories: string[];
    sparkle: boolean;
    counters: { manual: number; mac: number };
    githubId: number;
    install: { build: string; release: string | null } | null;
    publicBaseUrl: string | null;
};

export type Draft = ResultOf<"draft">;

export type Approval = {
    id: string;
    orgId: string;
    organization: string;
    projectId: string;
    project: string;
    channelId: string;
    channel: string;
    repositoryId: number;
    repository: string;
    branch: string;
    commit: string;
    workflow: string;
    version: string;
    versionCode: number;
    macBuildNumber: number | null;
    draftRevision: number;
    baselineRelease: string | null;
    translations: Record<string, string>;
    changes: string;
    issuedAt: string;
    expiresAt: string;
    snapshot: {
        source: Source;
        policy: Policy;
        delivery: Delivery;
        sourceRevision: number;
        policyRevision: number;
        settingsRevision: number;
    };
};

export type Plan = Array<{
    id: string;
    channelId: string;
    state:
        | "published"
        | "failed"
        | "queued"
        | "dispatching"
        | "building"
        | "signing"
        | "releasing"
        | "cancelled";
    version: string;
    versionCode: number;
    versionCommit: string | null;
    runId: number | null;
    buildNumber: number;
    pastRuns: Array<number>;
    paused: boolean;
    githubPublishedAt: Date | null;
    followUps: Array<FollowUp>;
    followUpAt: Date | null;
    destinations: Array<string>;
    sparkle: boolean;
    mirrors: boolean;
    github: boolean;
    commit: string;
    operation: string | null;
    activating: boolean;
    signatureCount: number;
    fileCount: number;
    dispatched: boolean;
    channelName: string;
    retryable: boolean;
    prepared: boolean;
    current: boolean;
    repository: string;
    error: string | null;
    createdAt: Date;
    publishedAt: Date | null;
}>[number] & {
    revision: number;
    commandId: string;
    commandRevision: number;
    cancellable: boolean;
    recovery: boolean;
    retained: boolean;
};

export type Job = Array<{
    destination: "rpm" | "apt" | "sparkle" | "mirrors";
    arch: string | null;
    state: "ready" | "failed" | "active" | "pending" | "preparing";
    error: string | null;
    publicationId: string | null;
    withdrawn: boolean;
}>[number];

export type History = Array<{
    id: string;
    state:
        | "published"
        | "failed"
        | "queued"
        | "dispatching"
        | "building"
        | "signing"
        | "releasing"
        | "cancelled";
    buildNumber: number;
    runId: number | null;
    error: string | null;
    recordedAt: Date;
    operation: string | null;
    signatureCount: number;
}>[number];

export type Note = Array<{
    releaseId: string;
    locale: string;
    notesMarkdown: string;
    updatedAt: string;
}>[number];

export type ReleaseDraft = Array<{
    channelName: string;
    id: string;
    projectId: string;
    channelId: string;
    version: string;
    translations: Record<string, string>;
    revision: number;
    createdAt: Date;
    updatedAt: Date;
}>[number] & { versionCode: number | null };
