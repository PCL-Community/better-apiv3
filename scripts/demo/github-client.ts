import { GitHubError } from "@/modules/automation/github-errors";
import { cookies, headers as requestHeaders } from "next/headers";
import { createHash } from "node:crypto";

const build = { appId: 101, slug: "pcl-preview-build" };
const release = { appId: 102, slug: "pcl-preview-release" };
export type AppIdentity = typeof build;

const actor = { id: 9042000000, login: "lin-preview" };
const repositories = [
    { id: 9042000011, full_name: "pcl-preview/launcher" },
    { id: 9042000012, full_name: "pcl-preview/toolkit" },
    { id: 9042000013, full_name: "pcl-preview/without-config" },
].map((repo) => (
    { ...repo, default_branch: "main", archived: false, disabled: false }
));
const protectedBranches = ["main", "release/v2"];

function file(data: unknown) {
    const bytes = Buffer.from(JSON.stringify(data));
    return {
        type: "file",
        size: bytes.length,
        content: bytes.toString("base64"),
        encoding: "base64",
    };
}

const descriptor = file({
    version: 1,
    build: {
        workflow: "release.yml",
        reusableWorkflows: ["package.yml"],
        versionFile: "metadata.json",
        basePointer: "/version/base",
        codePointer: "/version/code",
    },
    sparkle: true,
    channels: { stable: "stable", beta: "beta", nightly: "nightly" },
    platforms: {
        windows: { architectures: ["x64", "arm64"], packages: ["portable"], direct: "portable" },
        macos: { architectures: ["universal"], packages: ["macos-app"], direct: "macos-app" },
        linux: {
            architectures: ["x64", "arm64"],
            packages: ["tar-gz", "deb", "rpm"],
            direct: "tar-gz",
        },
    },
});
const inputs = [
    "plan_id",
    "plan_sha256",
    "expected_sha",
    "channel",
    "version",
    "version_code",
    "build_spec",
];
const workflow = file({
    on: {
        workflow_dispatch: {
            inputs: Object.fromEntries(inputs.map((key) => [
                key,
                { type: "string" },
            ])),
        },
    },
});

export async function readApps() {
    const configured = (
                           await cookies()
                       ).get("demo-github")?.value === "1";
    const source = (
                       await requestHeaders()
                   ).get("x-local-source") === "1";
    return configured || source
        ? { build, release }
        : null;
}

export async function appJwt(app: AppIdentity) {
    return app.slug;
}

export const headers: (token: string) => Record<string, string> = () => {
    throw new GitHubError(403);
};

export async function githubRequest(
    token: string,
    path: string,
    method = "GET",
    _body?: unknown,
    signal?: AbortSignal,
): Promise<unknown> {
    signal?.throwIfAborted();
    const app = [build, release].find((candidate) => candidate.slug === token);
    if (!app) {
        throw new GitHubError(401);
    }
    const { pathname, searchParams } = new URL(path, "https://github.invalid");
    const installation = {
        id: app.appId + 110,
        app_id: app.appId,
        app_slug: app.slug,
        suspended_at: null,
        permissions: {
            actions: "write",
            contents: app === build
                ? "read"
                : "write",
        },
    };
    if (method === "POST" && pathname === `/app/installations/${installation.id}/access_tokens`) {
        return { token: app.slug, expires_at: new Date(Date.now() + 3600000).toISOString() };
    }
    if (method !== "GET") {
        throw new GitHubError(403);
    }
    switch (pathname) {
        case "/app":
            return { id: app.appId, slug: app.slug };
        case "/app/installations":
            return [installation];
        case "/user/" + actor.id:
            return actor;
        case "/installation/repositories":
            return { total_count: repositories.length, repositories };
    }
    const [, prefix, owner, name, ...parts] = pathname.split("/");
    const repo = repositories.find((entry) => entry.full_name === `${owner}/${name}`);
    if (prefix !== "repos" || !repo) {
        throw new GitHubError(404);
    }
    const resource = parts.join("/");
    switch (resource) {
        case "":
            return repo;
        case "installation":
            return installation;
        case `collaborators/${actor.login}/permission`:
            return { permission: "admin", user: actor };
        case "branches":
            return protectedBranches.map((name) => (
                { name, protected: true }
            ));
        case "contents/.apiv3/release.yml":
            if (repo.full_name === "pcl-preview/without-config") {
                throw new GitHubError(404);
            }
            return descriptor;
        case "contents/metadata.json":
            if (!searchParams.has("ref")) {
                throw new GitHubError(404);
            }
            return file({
                version: repo.full_name === "pcl-preview/toolkit"
                    ? { base: "1.4.0", code: 140 }
                    : { base: "2.12.0", code: 2412 },
            });
        case "actions/workflows/release.yml":
            return { state: "active" };
        case "contents/.github/workflows/release.yml":
            return workflow;
        case "contents/.github/workflows/package.yml":
            return file({ on: { workflow_call: {} } });
    }
    if (resource.startsWith("branches/")) {
        const ref = decodeURIComponent(resource.slice("branches/".length));
        const isProtected = protectedBranches.includes(ref);
        if (isProtected || ref === "dev") {
            const sha = createHash("sha256")
                .update(repo.full_name + "@" + ref)
                .digest("hex")
                .slice(0, 40);
            return { protected: isProtected, commit: { sha } };
        }
    }
    throw new GitHubError(404);
}
