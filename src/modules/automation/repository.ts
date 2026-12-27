import { getDb } from "@/infrastructure/db";
import { account } from "@/infrastructure/db/schema";
import { ApiError } from "@/infrastructure/http/errors";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import {
    type AppIdentity,
    appJwt,
    checkInstallation,
    findInstallation,
    GitHubError,
    githubRequest,
    installationSchema,
    mintToken,
    readApps,
} from "./github-app";
import { branchName, repositoryName } from "./protocol";

export const connectionSchema = z.strictObject({
    repository: repositoryName,
    ref: branchName,
    github: z.boolean(),
});
const repoSchema = z.object({
    id: z.int().positive(),
    full_name: z.string(),
    default_branch: z.string(),
    archived: z.boolean(),
    disabled: z.boolean(),
});
type Repo = z.infer<typeof repoSchema>;
const toOption = (r: Repo) => (
    {
        repository: r.full_name,
        repositoryId: r.id,
        defaultBranch: r.default_branch,
    }
);
const noAccess = () =>
    ApiError.forbidden(
        "GITHUB_REPOSITORY_ACCESS",
        "请确认已为此仓库安装构建 App，且当前 GitHub 账号有仓库管理权限",
    );
const readable = (repo: Repo) =>
    !repo.archived && !repo.disabled && repositoryName.safeParse(repo.full_name).success;

export function repositoryError(error: unknown) {
    if (error instanceof ApiError) {
        return error;
    }
    if (error instanceof GitHubError) {
        if (error.status === 401) {
            return ApiError.unavailable("GITHUB_APP_INVALID", "GitHub App 身份验证失败");
        }
        if (error.status === 403 || error.status === 429) {
            return ApiError.unavailable(
                "GITHUB_REQUEST_DENIED",
                "GitHub 拒绝请求，请检查权限或稍后重试",
            );
        }
        if (error.status === 404 || error.status === 422) {
            return noAccess();
        }
    }
    return ApiError.unavailable("GITHUB_REQUEST_FAILED", "无法从 GitHub 获取仓库信息，请稍后重试");
}

async function githubId(userId: string) {
    const [user] = await getDb()
        .select({ id: account.accountId })
        .from(account)
        .where(and(eq(account.userId, userId), eq(account.providerId, "github")));
    if (!user || !/^[1-9]\d*$/.test(user.id)) {
        throw ApiError.forbidden("GITHUB_ACCOUNT_NOT_FOUND", "请使用 GitHub 账号登录");
    }
    return user.id;
}

async function githubLogin(token: string, id: string, signal?: AbortSignal) {
    const actor = z
        .object({ id: z.int(), login: z.string().min(1) })
        .parse(await githubRequest(token, "/user/" + id, "GET", undefined, signal));
    if (String(actor.id) !== id) {
        throw noAccess();
    }
    return actor;
}

async function manages(
    token: string,
    actor: { login: string; id: number },
    repo: Repo,
    signal?: AbortSignal,
) {
    try {
        const data = await githubRequest(
            token,
            `/repos/${repo.full_name}/collaborators/${encodeURIComponent(actor.login)}/permission`,
            "GET",
            undefined,
            signal,
        );
        const result = z
            .object({ permission: z.string(), user: z.object({ id: z.int() }).nullish() })
            .parse(data);
        return result.permission === "admin" && result.user?.id === actor.id;
    } catch (e) {
        if (e instanceof GitHubError && e.status === 404) {
            return false;
        }
        throw e;
    }
}

async function discover(build: AppIdentity, userId: string) {
    const id = await githubId(userId);
    const jwt = await appJwt(build);
    const signal = AbortSignal.timeout(20000);
    const identity = z
        .object({ id: z.int(), slug: z.string() })
        .parse(await githubRequest(jwt, "/app", "GET", undefined, signal));
    if (identity.id !== build.appId || identity.slug !== build.slug) {
        throw ApiError.unavailable("GITHUB_APP_INVALID", "请核对构建 App 的 ID 和应用标识");
    }
    const installations = z
        .array(installationSchema)
        .parse(await githubRequest(
            jwt,
            "/app/installations?per_page=11",
            "GET",
            undefined,
            signal,
        ));
    const options: ReturnType<typeof toOption>[] = [];
    let truncated = installations.length > 10;
    let discoveryError: string | undefined;
    let remaining = 100;
    let actor: Awaited<ReturnType<typeof githubLogin>> | undefined;
    for (const installation of installations.slice(0, 10)) {
        if (installation.suspended_at) {
            continue;
        }
        if (!remaining) {
            truncated = true;
            break;
        }
        try {
            const installationId = checkInstallation(installation, build, "build");
            const { token } = await mintToken(
                jwt,
                installationId,
                { metadata: "read" },
                undefined,
                signal,
            );
            actor ??= await githubLogin(token, id, signal);
            const current = actor;
            const page = z
                .object({ total_count: z.int(), repositories: z.array(repoSchema) })
                .parse(
                    await githubRequest(
                        token,
                        `/installation/repositories?per_page=${remaining}`,
                        "GET",
                        undefined,
                        signal,
                    ),
                );
            if (page.total_count > page.repositories.length) {
                truncated = true;
            }
            remaining -= page.repositories.length;
            const candidates = page.repositories.filter(readable);
            for (let i = 0; i < candidates.length; i += 4) {
                const batch = candidates.slice(i, i + 4);
                const allowed = await Promise.all(
                    batch.map(async (repo) => {
                        try {
                            return await manages(token, current, repo, signal);
                        } catch (error) {
                            if (error instanceof GitHubError && error.status === 403) {
                                truncated = true;
                                return false;
                            }
                            throw error;
                        }
                    }),
                );
                options.push(...batch.filter((_, index) => allowed[index]).map(toOption));
            }
        } catch (error) {
            const failure = repositoryError(error);
            if (failure.code === "GITHUB_APP_INVALID") {
                throw failure;
            }
            discoveryError = failure.code;
            truncated = true;
            if (signal.aborted || (
                error instanceof GitHubError && error.status === 429
            )) {
                break;
            }
        }
    }
    return {
        options: options.sort((a, b) => a.repository.localeCompare(b.repository)),
        truncated,
        discoveryError: options.length
            ? undefined
            : discoveryError,
    };
}

export async function repositoryOptions(userId: string) {
    const configured = await readApps();
    if (!configured) {
        return { apps: null, options: [], truncated: false };
    }
    const { build, release } = configured;
    const apps = { build: build.slug, release: release?.slug };
    try {
        return {
            apps, ...(
                await discover(build, userId)
            ),
        };
    } catch (error) {
        const failure = repositoryError(error);
        if (failure.code === "GITHUB_APP_INVALID") {
            throw failure;
        }
        return { apps, options: [], truncated: false, discoveryError: failure.code };
    }
}

async function access(userId: string, repository: string, github: boolean) {
    const apps = await readApps();
    if (!apps || (
        github && !apps.release
    )) {
        throw ApiError.unavailable("GITHUB_APP_MISSING", "请先配置对应的 GitHub App");
    }
    const id = await githubId(userId);
    const jwt = await appJwt(apps.build);
    const installationId = await findInstallation(jwt, apps.build, repository, "build");
    const { token } = await mintToken(jwt, installationId, { metadata: "read" });
    const actor = await githubLogin(token, id);
    const repo = repoSchema.parse(await githubRequest(token, "/repos/" + repository));
    if (
        !readable(repo) ||
        repo.full_name.toLowerCase() !== repository.toLowerCase() ||
        !(
            await manages(token, actor, repo)
        )
    ) {
        throw noAccess();
    }
    return { option: toOption(repo), jwt, installationId };
}

export async function authorizeRepository(userId: string, repository: string, github: boolean) {
    return (
        await access(userId, repository, github)
    ).option;
}

export async function protectedBranches(userId: string, repository: string) {
    const { option, jwt, installationId } = await access(userId, repository, false);
    const { token } = await mintToken(
        jwt,
        installationId,
        { contents: "read" },
        option.repositoryId,
    );
    const data = z
        .array(z.object({ name: z.string(), protected: z.boolean() }))
        .parse(
            await githubRequest(
                token,
                `/repos/${option.repository}/branches?protected=true&per_page=100`,
            ),
        );
    return {
        branches: data
            .filter((b) => b.protected && branchName.safeParse(b.name).success)
            .map((b) => b.name),
        truncated: data.length === 100,
    };
}
