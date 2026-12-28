import { matchesProposal } from "@/app/admin/organizations/[orgId]/projects/[projectId]/automation/device";
import { approvalSchema } from "@/modules/automation/protocol";
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";

it.each(["stable", "beta"])("binds the Sparkle build number to a %s proposal", (channel) => {
    const scope = { orgId: randomUUID(), projectId: randomUUID(), project: "desktop" };
    const channelId = randomUUID();
    const source = {
        repositoryId: 1,
        repository: "demo/app",
        ref: "main",
        workflow: "release.yml",
        epoch: 1,
        policyVersion: 1,
    };
    const draft = {
        version: channel === "stable" ? "2.0.0" : "2.0.0-beta.1",
        changes: "Changes",
        draftRevision: 3,
    };
    const now = Date.now();
    const issuedAt = new Date(now).toISOString();
    const target = { platform: "macos", arch: "arm64", packageFormat: "macos-app" } as const;
    const id = randomUUID();
    const settings = {
        ...source,
        enabled: true,
        schedule: null,
        github: null,
        targetIds: [id],
        keys: [],
        signerTokenHashes: [],
        approvalKeys: [],
        lifetimeHours: 48,
        renewHours: 12,
        reusableWorkflows: [],
        sparkle: true,
    };
    const proposal = approvalSchema.parse({
        ...scope,
        ...source,
        ...draft,
        id: randomUUID(),
        channelId,
        channel,
        commit: "a".repeat(40),
        mode: "manual",
        versionCode: 52,
        publishGithub: false,
        targets: [target],
        sparkle: true,
        macBuildNumber: 10001,
        issuedAt,
        expiresAt: new Date(now + 7200000).toISOString(),
    });

    function matches(macBuildNumber: number | undefined, sparkle = true) {
        return matchesProposal(
            JSON.stringify({ ...proposal, sparkle, macBuildNumber }),
            scope,
            channelId,
            channel,
            { ...settings, sparkle },
            [
                {
                    ...target,
                    id,
                    delivery: "direct",
                    label: null,
                    createdAt: issuedAt,
                    projectId: scope.projectId,
                    organizationId: scope.orgId,
                },
            ],
            draft,
        );
    }

    expect(matches(proposal.macBuildNumber)).toBe(true);
    expect(matches(undefined, false)).toBe(true);
    expect(matches(proposal.macBuildNumber, false)).toBe(false);
    for (const value of [undefined, 0, -1, 1.5, 2147483648]) {
        expect(matches(value)).toBe(false);
    }
});
