import type { accessRules } from "@/infrastructure/db/schema";

import type { MembershipState } from "./github";

export type AccessRule = typeof accessRules.$inferSelect;

export type RuleFacts = {
    githubUserId: string;
    orgMemberships: Map<string, MembershipState>;
    teamMemberships: Map<string, MembershipState>;
};

export type EvaluatedRule = {
    rule: AccessRule;
    matched: boolean;
};

export function teamKey(org: string, team: string): string {
    return `${org.toLowerCase()}/${team.toLowerCase()}`;
}

export function matchRule(rule: AccessRule, facts: RuleFacts): boolean {
    switch (rule.kind) {
        case "github_user":
            return rule.githubUserId === facts.githubUserId;
        case "github_org":
            return (
                rule.githubOrgSlug !== null &&
                facts.orgMemberships.get(rule.githubOrgSlug.toLowerCase()) === "active"
            );
        case "github_team":
            return (
                rule.githubOrgSlug !== null &&
                rule.githubTeamSlug !== null &&
                facts.teamMemberships.get(teamKey(rule.githubOrgSlug, rule.githubTeamSlug))
                === "active"
            );
        default:
            return false;
    }
}

export function evaluateRules(
    rules: AccessRule[],
    facts: RuleFacts,
    combinator: "any" | "all",
): { allowedByRules: boolean; evaluated: EvaluatedRule[] } {
    const evaluated = rules.map((rule) => (
        { rule, matched: matchRule(rule, facts) }
    ));
    const allowedByRules =
        combinator === "all"
            ? evaluated.length > 0 && evaluated.every((item) => item.matched)
            : evaluated.some((item) => item.matched);

    return { allowedByRules, evaluated };
}
