import { ApiError } from "@/infrastructure/http/errors";

export class GitHubError extends Error {
    constructor(readonly status: number) {
        super(`GitHub HTTP ${status}`);
    }
}

export function invalidCredentials() {
    return ApiError.unavailable(
        "GITHUB_APP_INVALID",
        "请检查 GitHub App 的配置文件、App ID、名称和私钥",
    );
}
