import { type Database, getDb } from "@/infrastructure/db";
import { accessRules, organizationRoleGrants, type OrgRole } from "@/infrastructure/db/schema";
import { getEnv } from "@/infrastructure/env";
import { getLogger } from "@/infrastructure/http/logger";
import { eq } from "drizzle-orm";

import { GitHubApiError, githubClient, type GitHubClient } from "./github";
import { type AccessRule, evaluateRules, teamKey } from "./rules";

export type RoleGrant = {
    organizationId: string;
    role: OrgRole;
    ruleId: string;
};

export type EligibilityResult = {
    allowed: boolean;
    reason: string | null;
    githubLogin: string;
    roles: RoleGrant[];
};

export type EligibilityInput = {
    userId: string;
    githubId: string;
    token: string;
};

export type EligibilityDeps = {
    db?: Database;
    github?: GitHubClient;
};

function allowedGitHubIds(): Set<string> {
    const env = getEnv();
    const ids = (
        env.LOGIN_ALLOWED_GITHUB_IDS ?? ""
    )
        .split(",")
        .map((value) => value.trim())
        .filter(Boolean);

    if (env.BOOTSTRAP_OWNER_GITHUB_ID) {
        ids.push(env.BOOTSTRAP_OWNER_GITHUB_ID);
    }

    return new Set(ids);
}

async function syncRoleGrants(db: Database, userId: string, grants: RoleGrant[]): Promise<void> {
    await db.transaction(async (tx) => {
        await tx.delete(organizationRoleGrants).where(eq(organizationRoleGrants.userId, userId));
        if (grants.length > 0) {
            await tx
                .insert(organizationRoleGrants)
                .values(
                    grants.map((grant) => (
                        {
                            organizationId: grant.organizationId,
                            userId,
                            ruleId: grant.ruleId,
                            role: grant.role,
                        }
                    )),
                )
                .onConflictDoNothing();
        }
    });
}

async function loadRules(db: Database): Promise<AccessRule[]> {
    return db.select().from(accessRules).where(eq(accessRules.enabled, true));
}

async function runBounded<T>(
    items: readonly T[],
    concurrency: number,
    worker: (item: T) => Promise<void>,
): Promise<void> {
    let cursor = 0;
    const workers = Array.from(
        { length: Math.min(concurrency, items.length) },
        async () => {
            while (cursor < items.length) {
                const index = cursor;
                cursor += 1;
                await worker(items[index]!);
            }
        },
    );
    await Promise.all(workers);
}

async function collectFacts(
    rules: AccessRule[],
    github: GitHubClient,
    token: string,
    githubUserId: string,
    githubLogin: string,
    whitelisted: boolean,
) {
    const orgMemberships = new Map<string, "active" | "pending" | null>();
    const teamMemberships = new Map<string, "active" | "pending" | null>();

    const uniqueOrgs = new Map<string, string>();
    const uniqueTeams = new Map<string, { org: string; team: string }>();

    for (const rule of rules) {
        if (rule.kind === "github_org" && rule.githubOrgSlug) {
            const slug = rule.githubOrgSlug.toLowerCase();
            if (!uniqueOrgs.has(slug)) {
                uniqueOrgs.set(slug, rule.githubOrgSlug);
            }
        }
        if (rule.kind === "github_team" && rule.githubOrgSlug && rule.githubTeamSlug) {
            const key = teamKey(rule.githubOrgSlug, rule.githubTeamSlug);
            if (!uniqueTeams.has(key)) {
                uniqueTeams.set(key, { org: rule.githubOrgSlug, team: rule.githubTeamSlug });
            }
        }
    }

    const handleRuleError = (error: unknown, target: string): null => {
        if (error instanceof GitHubApiError && error.status === 401) {
            throw error;
        }
        if (whitelisted || (
            error instanceof GitHubApiError && error.status === 403
        )) {
            getLogger().warn(
                { err: error, target, githubUserId },
                "github access rule lookup failed; treating rule as non-matching",
            );
            return null;
        }
        throw error;
    };

    await runBounded([...uniqueOrgs.entries()], 4, async ([slug, originalOrg]) => {
        try {
            orgMemberships.set(slug, await github.getOrgMembership(token, originalOrg));
        } catch (error) {
            orgMemberships.set(slug, handleRuleError(error, `org:${originalOrg}`));
        }
    });

    await runBounded([...uniqueTeams.entries()], 4, async ([key, { org, team }]) => {
        try {
            teamMemberships.set(key, await github.getTeamMembership(token, org, team, githubLogin));
        } catch (error) {
            teamMemberships.set(key, handleRuleError(error, `team:${org}/${team}`));
        }
    });

    return { githubUserId, orgMemberships, teamMemberships };
}

export async function checkLoginEligibility(
    input: EligibilityInput,
    deps: EligibilityDeps = {},
): Promise<EligibilityResult> {
    const db = deps.db ?? getDb();
    const github = deps.github ?? githubClient;
    const env = getEnv();

    const user = await github.getUser(input.token);
    if (user.id !== input.githubId) {
        await syncRoleGrants(db, input.userId, []);
        return {
            allowed: false,
            reason: "GitHub 身份与本地账号不一致，请重新登录",
            githubLogin: user.login,
            roles: [],
        };
    }

    const rules = await loadRules(db);
    const whitelisted = allowedGitHubIds().has(input.githubId);

    if (rules.length === 0) {
        await syncRoleGrants(db, input.userId, []);
        return {
            allowed: whitelisted,
            reason: whitelisted
                ? null
                : "尚未配置登录准入规则，请联系管理员",
            githubLogin: user.login,
            roles: [],
        };
    }

    const facts = await collectFacts(
        rules,
        github,
        input.token,
        input.githubId,
        user.login,
        whitelisted,
    );
    const { allowedByRules, evaluated } = evaluateRules(rules, facts, env.LOGIN_RULE_COMBINATOR);

    const roles: RoleGrant[] = evaluated
        .filter(
            (item): item is { rule: AccessRule; matched: true } =>
                item.matched && item.rule.organizationId !== null && item.rule.role !== null,
        )
        .map((item) => (
            {
                organizationId: item.rule.organizationId as string,
                role: item.rule.role as OrgRole,
                ruleId: item.rule.id,
            }
        ));

    const allowed = whitelisted || allowedByRules;
    await syncRoleGrants(
        db,
        input.userId,
        allowed
            ? roles
            : [],
    );

    if (allowed) {
        return {
            allowed: true,
            reason: null,
            githubLogin: user.login,
            roles,
        };
    }

    return {
        allowed: false,
        reason:
            env.LOGIN_RULE_COMBINATOR === "all"
                ? "GitHub 组织或 Team 资格不满足全部登录规则"
                : "当前 GitHub 账号不在允许登录的名单中",
        githubLogin: user.login,
        roles: [],
    };
}
