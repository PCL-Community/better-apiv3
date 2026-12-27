import { ApiError } from "@/infrastructure/http/errors";
import { z } from "zod";
import { type AppIdentity, appJwt, githubRequest, readApps } from "./github-client";
import { invalidCredentials } from "./github-errors";

export { type AppIdentity, appJwt, githubRequest, headers, readApps } from "./github-client";
export { GitHubError } from "./github-errors";

type Repository = { repositoryId: number; repository: string };
const cached = new Map<string, { token: string; expires: number }>();

export const installationSchema = z.object({
    id: z.int().positive(),
    app_id: z.int().positive(),
    app_slug: z.string(),
    suspended_at: z.string().nullable(),
    permissions: z.object({ actions: z.string().optional(), contents: z.string().optional() }),
});

export function checkInstallation(
    data: z.infer<typeof installationSchema>,
    app: AppIdentity,
    purpose: "build" | "release",
) {
    if (data.app_id !== app.appId || data.app_slug !== app.slug) {
        throw invalidCredentials();
    }
    const { actions, contents } = data.permissions;
    if (
        data.suspended_at ||
        (
            purpose === "build"
                ? actions !== "write" || !["read", "write"].includes(contents ?? "")
                : contents !== "write"
        )
    ) {
        throw ApiError.forbidden(
            "GITHUB_APP_PERMISSIONS",
            "请检查 GitHub App 的安装状态和仓库权限",
        );
    }
    return data.id;
}

export async function findInstallation(
    jwt: string,
    app: AppIdentity,
    repository: string,
    purpose: "build" | "release",
) {
    const data = installationSchema.parse(
        await githubRequest(jwt, "/repos/" + repository + "/installation"),
    );
    return checkInstallation(data, app, purpose);
}

export async function mintToken(
    jwt: string,
    id: number,
    permissions: Record<string, string>,
    repositoryId?: number,
    signal?: AbortSignal,
) {
    return z.object({ token: z.string().min(1), expires_at: z.iso.datetime() }).parse(
        await githubRequest(
            jwt,
            `/app/installations/${id}/access_tokens`,
            "POST",
            {
                ...(
                    repositoryId
                        ? { repository_ids: [repositoryId] }
                        : {}
                ),
                permissions,
            },
            signal,
        ),
    );
}

export async function installation(config: Repository, purpose: "build" | "release") {
    const apps = await readApps();
    const app = apps?.[purpose];
    if (!app) {
        throw ApiError.unavailable("GITHUB_APP_MISSING", "未配置对应的 GitHub App");
    }
    const key = JSON.stringify([app, config.repositoryId, config.repository, purpose]);
    const previous = cached.get(key);
    if (previous && previous.expires > Date.now() + 120_000) {
        return previous.token;
    }
    const jwt = await appJwt(app);
    const id = await findInstallation(jwt, app, config.repository, purpose);
    const result = await mintToken(
        jwt,
        id,
        purpose === "build"
            ? { actions: "write", contents: "read" }
            : { contents: "write" },
        config.repositoryId,
    );
    if (cached.size >= 512) {
        cached.clear();
    }
    cached.set(key, { token: result.token, expires: Date.parse(result.expires_at) });
    return result.token;
}
