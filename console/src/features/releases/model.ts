import type { ResultOf, Schema } from "@/api/contract";

export type AutomationSettings = {
    epoch: number;
    policyVersion: number;
    keys: Schema["ResultKey"][];
    signerTokenHashes: Array<string>;
    approvalKeys: Array<string>;
    targetIds: Array<string>;
    lifetimeHours: number;
    renewHours: number;
    schedule: {
        cron: string;
        timezone: string;
        versionFile: string;
        basePointer: string;
        codePointer: string;
        suffix: string;
    } | null;
    github: {
        prerelease: boolean;
        followUps: Array<{ workflow: string; inputs: Record<string, string> }>;
    } | null;
    enabled: boolean;
    repository: string;
    repositoryId: number;
    ref: string;
    workflow: string;
    reusableWorkflows: Array<string>;
    baseline?: { base: string; code: number } | undefined;
    versionRule?: Schema["ResultVersionRule"] | undefined;
    retention?: number | undefined;
    repositories?: Array<"rpm" | "apt"> | undefined;
    sparkle?: boolean | undefined;
    mirrors?: boolean | undefined;
};

export type State = Schema["ResultPlanState"];

export function viewState(state: State) {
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

export type Settings = ResultOf<"releaseSettings">;
export type Authorities = NonNullable<Settings["policies"]>;
export type Channel = Settings["channels"][number];
export type Device = Settings["devices"][number];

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

export type Draft = ResultOf<"draft">;

export type Approval = Schema["ResultApproval"];

export type Plan = ReturnType<typeof import("./detail").planView>;
