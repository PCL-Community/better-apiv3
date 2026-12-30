import { operationSignal } from "@/infrastructure/http/admission";
import { DependencyGuard } from "@/infrastructure/http/dependency";
const identityRequests = new DependencyGuard(32);
const GITHUB_API = "https://api.github.com";
const API_VERSION = "2026-03-10";
const TIMEOUT_MS = 8_000;

export type GitHubUser = {
    id: string;
    login: string;
    name: string | null;
    email: string | null;
    avatarUrl: string | null;
};

export type MembershipState = "active" | "pending" | null;

export class GitHubApiError extends Error {
    constructor(
        readonly status: number,
        readonly code: string,
        message: string,
        readonly retryable: boolean,
    ) {
        super(message);
        this.name = "GitHubApiError";
    }
}

export type GitHubClient = {
    getUser(token: string): Promise<GitHubUser>;
    getOrgMembership(token: string, org: string): Promise<MembershipState>;
    getTeamMembership(
        token: string,
        org: string,
        team: string,
        login: string,
    ): Promise<MembershipState>;
};

async function githubFetch(token: string, path: string) {
    try {
        return await identityRequests.run(
            () => fetchIdentity(token, path),
            (error) => error instanceof GitHubApiError && error.status >= 500,
        );
    } catch (error) {
        if (error instanceof GitHubApiError) {
            throw error;
        }
        throw new GitHubApiError(503, "GITHUB_BUSY", "GitHub 身份核验暂时繁忙", true);
    }
}
async function fetchIdentity(token: string, path: string): Promise<Response> {
    let response: Response;
    try {
        response = await fetch(`${GITHUB_API}${path}`, {
            headers: {
                authorization: `Bearer ${token}`,
                accept: "application/vnd.github+json",
                "x-github-api-version": API_VERSION,
                "user-agent": "better-apiv3",
            },
            signal: operationSignal(TIMEOUT_MS),
            cache: "no-store",
        });
    } catch {
        throw new GitHubApiError(503, "GITHUB_UNAVAILABLE", "无法连接 GitHub，请稍后重试", true);
    }

    if (response.status === 401) {
        throw new GitHubApiError(
            401,
            "GITHUB_TOKEN_INVALID",
            "GitHub 授权已失效，请重新登录",
            false,
        );
    }
    if (response.status === 429) {
        throw new GitHubApiError(
            429,
            "GITHUB_RATE_LIMITED",
            "GitHub 请求过于频繁，请稍后重试",
            true,
        );
    }
    if (response.status === 403 && response.headers.get("x-ratelimit-remaining") === "0") {
        throw new GitHubApiError(
            429,
            "GITHUB_RATE_LIMITED",
            "GitHub 请求过于频繁，请稍后重试",
            true,
        );
    }
    if (response.status >= 500) {
        throw new GitHubApiError(503, "GITHUB_UNAVAILABLE", "GitHub 暂时不可用，请稍后重试", true);
    }
    return response;
}

function encode(value: string): string {
    return encodeURIComponent(value);
}

export const githubClient: GitHubClient = {
    async getUser(token) {
        const response = await githubFetch(token, "/user");
        if (response.status === 403) {
            throw new GitHubApiError(403, "GITHUB_FORBIDDEN", "无法读取 GitHub 身份信息", false);
        }
        if (!response.ok) {
            throw new GitHubApiError(
                response.status,
                "GITHUB_USER_FAILED",
                "无法读取 GitHub 身份信息",
                false,
            );
        }

        const data = (await response.json()) as {
            id?: number | string;
            login?: string;
            name?: string | null;
            email?: string | null;
            avatar_url?: string | null;
        };

        if (data.id === undefined || !data.login) {
            throw new GitHubApiError(
                502,
                "GITHUB_USER_INVALID",
                "GitHub 返回的身份信息不完整",
                false,
            );
        }

        return {
            id: String(data.id),
            login: data.login,
            name: data.name ?? null,
            email: data.email ?? null,
            avatarUrl: data.avatar_url ?? null,
        };
    },

    async getOrgMembership(token, org) {
        const response = await githubFetch(token, `/user/memberships/orgs/${encode(org)}`);
        if (response.status === 404) {
            return null;
        }
        if (response.status === 403) {
            throw new GitHubApiError(
                403,
                "GITHUB_ORG_ACCESS_RESTRICTED",
                "无法读取组织成员信息，可能需要在 GitHub 组织设置中批准该 OAuth App",
                false,
            );
        }
        if (!response.ok) {
            throw new GitHubApiError(502, "GITHUB_ORG_QUERY_FAILED", "组织成员查询失败", false);
        }
        const data = (await response.json()) as { state?: "active" | "pending" };
        return data.state ?? null;
    },

    async getTeamMembership(token, org, team, login) {
        const response = await githubFetch(
            token,
            `/orgs/${encode(org)}/teams/${encode(team)}/memberships/${encode(login)}`,
        );
        if (response.status === 404) {
            return null;
        }
        if (response.status === 403) {
            throw new GitHubApiError(
                403,
                "GITHUB_TEAM_ACCESS_RESTRICTED",
                "无法读取 Team 成员信息，请确认 OAuth App 已被组织批准并具有 read:org 权限",
                false,
            );
        }
        if (!response.ok) {
            throw new GitHubApiError(502, "GITHUB_TEAM_QUERY_FAILED", "Team 成员查询失败", false);
        }
        const data = (await response.json()) as { state?: "active" | "pending" };
        return data.state ?? null;
    },
};
