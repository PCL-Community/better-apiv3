import { type Database, getDb } from "@/infrastructure/db";
import {
    accessRules,
    account,
    organizationAccessVersions,
    organizationRoleGrants,
    organizations,
    type OrgRole,
} from "@/infrastructure/db/schema";
import { getConfig, getEnv } from "@/infrastructure/config";
import { getLogger } from "@/infrastructure/http/logger";
import { ApiError } from "@/infrastructure/http/errors";
import { notifyAccessChange } from "@/modules/access/notifications";
import { getEffectiveRole, getRoleGrants } from "@/modules/access/queries";
import {
    bumpMemberAccess,
    bumpOrganizationPolicy,
    revokeOrphanSessions,
} from "@/modules/access/versions";
import { recordAudit } from "@/modules/audit/service";
import { and, eq, inArray } from "drizzle-orm";
import { isDeepStrictEqual } from "node:util";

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
    const ids = [...getConfig().security.login.allowedGitHubIds];

    if (env.BOOTSTRAP_OWNER_GITHUB_ID) {
        ids.push(env.BOOTSTRAP_OWNER_GITHUB_ID);
    }

    return new Set(ids);
}

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

async function replaceGrants(
    tx: Transaction,
    organizationId: string,
    userId: string,
    grants: RoleGrant[],
) {
    const previous = await getRoleGrants(tx, organizationId, userId);
    const previousRole = await getEffectiveRole(tx, organizationId, userId);
    const changed = !isDeepStrictEqual(
        new Map(previous.map((g) => [g.ruleId, g.role])),
        new Map(grants.map((g) => [g.ruleId, g.role])),
    );
    const condition = and(
        eq(organizationRoleGrants.organizationId, organizationId),
        eq(organizationRoleGrants.userId, userId),
    );
    if (!changed) {
        await tx.update(organizationRoleGrants).set({ verifiedAt: new Date() }).where(condition);
        return false;
    }
    await tx.delete(organizationRoleGrants).where(condition);
    if (grants.length) {
        await tx
            .insert(organizationRoleGrants)
            .values(grants.map((grant) => ({ ...grant, userId })));
    }
    const nextRole = await getEffectiveRole(tx, organizationId, userId);
    await bumpMemberAccess(tx, organizationId, userId, nextRole);
    await bumpOrganizationPolicy(tx, organizationId);
    await recordAudit(tx, {
        organizationId,
        action: "organization.grants_synced",
        targetType: "user",
        targetId: userId,
        metadata: { previousRole, nextRole },
    });
    return true;
}

async function loadRules(db: Pick<Database, "select">): Promise<AccessRule[]> {
    return db
        .select()
        .from(accessRules)
        .where(eq(accessRules.enabled, true))
        .orderBy(accessRules.id);
}

async function syncRoleGrants(
    db: Database,
    userId: string,
    grants: RoleGrant[],
    rules?: AccessRule[],
): Promise<void> {
    const changed = await db.transaction(async (tx) => {
        const previous = await tx
            .selectDistinct({ id: organizationRoleGrants.organizationId })
            .from(organizationRoleGrants)
            .where(eq(organizationRoleGrants.userId, userId));
        const ids = [
            ...new Set([...previous.map((r) => r.id), ...grants.map((g) => g.organizationId)]),
        ].sort();
        if (ids.length) {
            await tx
                .select({ id: organizations.id })
                .from(organizations)
                .where(inArray(organizations.id, ids))
                .orderBy(organizations.id)
                .for("update");
        }
        if (rules && !isDeepStrictEqual(await loadRules(tx), rules)) {
            throw new GitHubApiError(
                503,
                "ACCESS_RULES_CHANGED",
                "登录规则已变更，请重新登录",
                true,
            );
        }
        const changed: string[] = [];
        for (const id of ids) {
            if (
                await replaceGrants(
                    tx,
                    id,
                    userId,
                    grants.filter((g) => g.organizationId === id),
                )
            ) {
                changed.push(id);
            }
        }
        return changed;
    });
    for (const id of changed) {
        notifyAccessChange(userId, id);
    }
}

async function runBounded<T>(
    items: readonly T[],
    concurrency: number,
    worker: (item: T) => Promise<void>,
): Promise<void> {
    let cursor = 0;
    const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
        while (cursor < items.length) {
            const index = cursor;
            cursor += 1;
            await worker(items[index]!);
        }
    });
    await Promise.all(workers);
}

async function collectFacts(
    rules: AccessRule[],
    github: GitHubClient,
    token: string,
    githubUserId: string,
    githubLogin: string,
    whitelisted: boolean,
    strict = false,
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
        if (strict || (error instanceof GitHubApiError && error.status === 401)) {
            throw error;
        }
        if (whitelisted || (error instanceof GitHubApiError && error.status === 403)) {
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
    const { ruleCombinator } = getConfig().security.login;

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
        await syncRoleGrants(db, input.userId, [], rules);
        return {
            allowed: whitelisted,
            reason: whitelisted ? null : "尚未配置登录准入规则，请联系管理员",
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
    const { allowedByRules, evaluated } = evaluateRules(rules, facts, ruleCombinator);

    const roles: RoleGrant[] = evaluated
        .filter(
            (item): item is { rule: AccessRule; matched: true } =>
                item.matched && item.rule.organizationId !== null && item.rule.role !== null,
        )
        .map((item) => ({
            organizationId: item.rule.organizationId as string,
            role: item.rule.role as OrgRole,
            ruleId: item.rule.id,
        }));

    const allowed = whitelisted || allowedByRules;
    await syncRoleGrants(db, input.userId, allowed ? roles : [], rules);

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
            ruleCombinator === "all"
                ? "GitHub 组织或 Team 资格不满足全部登录规则"
                : "当前 GitHub 账号不在允许登录的名单中",
        githubLogin: user.login,
        roles: [],
    };
}

const pending = new Map<string, Promise<void>>();

export function refreshOrganizationGrants(
    db: Database,
    organizationId: string,
    userId: string,
    policyVersion: number,
    accessVersion: number,
) {
    const key = JSON.stringify([organizationId, userId, policyVersion, accessVersion]);
    const running = pending.get(key);
    if (running) {
        return running;
    }
    const refresh = refreshGrants(db, organizationId, userId, policyVersion, accessVersion).finally(
        () => pending.delete(key),
    );
    pending.set(key, refresh);
    return refresh;
}

async function refreshGrants(
    db: Database,
    organizationId: string,
    userId: string,
    policyVersion: number,
    accessVersion: number,
) {
    const rules = (
        await db
            .select({ rule: accessRules })
            .from(organizationRoleGrants)
            .innerJoin(accessRules, eq(organizationRoleGrants.ruleId, accessRules.id))
            .where(
                and(
                    eq(organizationRoleGrants.organizationId, organizationId),
                    eq(organizationRoleGrants.userId, userId),
                    eq(accessRules.organizationId, organizationId),
                    eq(accessRules.enabled, true),
                ),
            )
    ).map((r) => r.rule);
    if (!rules.length) {
        return;
    }
    const [github] = await db
        .select({ id: account.accountId, accountId: account.id })
        .from(account)
        .where(and(eq(account.userId, userId), eq(account.providerId, "github")))
        .limit(1);
    let grants: RoleGrant[] = [];
    try {
        if (!github) {
            throw ApiError.unauthorized();
        }
        const { getAuth } = await import("./auth");
        const { accessToken: token } = await getAuth().api.getAccessToken({
            body: { accountId: github.accountId, userId },
        });
        if (!token) {
            throw ApiError.unauthorized();
        }
        const profile = await githubClient.getUser(token);
        if (profile.id === github.id) {
            const facts = await collectFacts(
                rules,
                githubClient,
                token,
                github.id,
                profile.login,
                false,
                true,
            );
            grants = evaluateRules(rules, facts, "any").evaluated.flatMap(({ rule, matched }) =>
                matched && rule.role ? [{ organizationId, ruleId: rule.id, role: rule.role }] : [],
            );
        }
    } catch {
        throw ApiError.unavailable(
            "GRANT_REFRESH_REQUIRED",
            "暂时无法验证 GitHub 组织权限，请稍后重试或重新登录",
        );
    }
    const changed = await db.transaction(async (tx) => {
        const [org] = await tx
            .select({ version: organizations.policyVersion })
            .from(organizations)
            .where(eq(organizations.id, organizationId))
            .for("update");
        if (org?.version !== policyVersion) {
            return false;
        }
        const [member] = await tx
            .select({ version: organizationAccessVersions.version })
            .from(organizationAccessVersions)
            .where(
                and(
                    eq(organizationAccessVersions.organizationId, organizationId),
                    eq(organizationAccessVersions.userId, userId),
                ),
            );
        if ((member?.version ?? 0) !== accessVersion) {
            return false;
        }
        const updated = await replaceGrants(tx, organizationId, userId, grants);
        if (updated && grants.length === 0) {
            await revokeOrphanSessions(tx, [userId]);
        }
        return updated;
    });
    if (changed) {
        notifyAccessChange(userId, organizationId);
    }
}
