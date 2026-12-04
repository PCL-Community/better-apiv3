import { type AccessRule, evaluateRules, matchRule, teamKey } from "@/infrastructure/auth/rules";
import { describe, expect, it } from "vitest";

const baseRule: AccessRule = {
    id: "rule_1",
    organizationId: "org_1",
    kind: "github_user",
    githubOrgId: null,
    githubOrgSlug: null,
    githubTeamId: null,
    githubTeamSlug: null,
    githubUserId: null,
    role: "viewer",
    enabled: true,
    createdAt: new Date(),
    updatedAt: new Date(),
};

function rule(partial: Partial<AccessRule> & Pick<AccessRule, "kind">): AccessRule {
    return { ...baseRule, ...partial };
}

describe("access rule evaluation", () => {
    const githubUserId = "116699482";

    it("matches a numeric user rule", () => {
        const value = rule({ kind: "github_user", githubUserId });
        expect(
            matchRule(value, {
                githubUserId,
                orgMemberships: new Map(),
                teamMemberships: new Map(),
            }),
        ).toBe(true);
    });

    it("only accepts active organization and team membership", () => {
        const active = rule({ kind: "github_org", githubOrgSlug: "acme" });
        const pending = rule({ kind: "github_org", githubOrgSlug: "pending-org" });
        const team = rule({
            kind: "github_team",
            githubOrgSlug: "Acme",
            githubTeamSlug: "Release",
        });

        const facts = {
            githubUserId,
            orgMemberships: new Map([
                ["acme", "active" as const],
                ["pending-org", "pending" as const],
            ]),
            teamMemberships: new Map([[teamKey("acme", "release"), "active" as const]]),
        };

        expect(matchRule(active, facts)).toBe(true);
        expect(matchRule(pending, facts)).toBe(false);
        expect(matchRule(team, facts)).toBe(true);
    });

    it("combines rules with any and all", () => {
        const first = rule({ kind: "github_user", githubUserId });
        const second = rule({ kind: "github_user", githubUserId: "other" });
        const facts = {
            githubUserId,
            orgMemberships: new Map(),
            teamMemberships: new Map(),
        };

        expect(evaluateRules([first, second], facts, "any").allowedByRules).toBe(true);
        expect(evaluateRules([first, second], facts, "all").allowedByRules).toBe(false);
    });
});
