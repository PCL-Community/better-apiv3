import { ApiError } from "@/infrastructure/http/errors";
import { readObjectStream } from "@/infrastructure/storage/s3";
import { z } from "zod";
import { GitHubError, githubRequest, headers, installation } from "./github-app";
import type { Approval, AutomationSettings, FileInfo } from "./protocol";

export { GitHubError };

type GitHubSettings = Pick<AutomationSettings, "repository" | "repositoryId" | "ref">;

export async function api(
    config: GitHubSettings,
    path: string,
    method = "GET",
    body?: unknown,
    purpose: "release" | "build" = "build",
) {
    const token = await installation(config, purpose);
    return githubRequest(token, `/repos/${config.repository}${path}`, method, body);
}

export async function getHead(config: GitHubSettings) {
    const branch = z
        .object({
            protected: z.boolean(),
            commit: z.object({ sha: z.string().regex(/^[a-f0-9]{40}$/) }),
        })
        .parse(await api(config, "/branches/" + encodeURIComponent(config.ref)));
    if (!branch.protected) {
        throw ApiError.conflict("UNPROTECTED_REF", "只允许从受保护的分支发布");
    }
    return branch.commit.sha;
}

export async function isAhead(config: GitHubSettings, base: string, head: string) {
    const comparison = z
        .object({ status: z.string() })
        .parse(await api(config, `/compare/${base}...${head}?per_page=1`));
    return comparison.status === "ahead";
}

function readPointer(value: unknown, pointer: string): unknown {
    for (const part of pointer.slice(1).split("/")) {
        const key = part.replaceAll("~1", "/").replaceAll("~0", "~");
        if (
            typeof value !== "object" ||
            value === null ||
            !Object.hasOwn(value, key) ||
            (
                Array.isArray(value) && !/^(0|[1-9]\d*)$/.test(key)
            )
        ) {
            return undefined;
        }
        value = (
            value as Record<string, unknown>
        )[key];
    }
    return value;
}

export async function getSourceVersion(
    config: GitHubSettings,
    commit: string,
    schedule: Pick<
        NonNullable<AutomationSettings["schedule"]>,
        "versionFile" | "basePointer" | "codePointer"
    >,
) {
    const file = await api(config, `/contents/${schedule.versionFile}?ref=${commit}`);
    const result = z
        .object({
            type: z.literal("file"),
            encoding: z.literal("base64"),
            content: z.string(),
            size: z
                .number()
                .int()
                .positive()
                .max(1024 * 1024),
        })
        .safeParse(file);
    if (!result.success) {
        throw ApiError.conflict("INVALID_VERSION_FILE", "需要提供不超过 1 MiB 的版本文件");
    }
    const bytes = Buffer.from(result.data.content, "base64");
    let document: unknown;
    try {
        if (bytes.length !== result.data.size) {
            throw new Error();
        }
        document = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch {
        throw ApiError.conflict("INVALID_VERSION_FILE", "版本文件必须是有效的 UTF-8 JSON");
    }
    const base = readPointer(document, schedule.basePointer);
    const code = readPointer(document, schedule.codePointer);
    if (
        typeof base !== "string" ||
        !/^\d+\.\d+\.\d+$/.test(base) ||
        typeof code !== "number" ||
        !Number.isInteger(code) ||
        code <= 0 ||
        code > 2147483647
    ) {
        throw ApiError.conflict("INVALID_SOURCE_VERSION", "请检查版本文件中的基础版本及版本码字段");
    }
    return { base, code };
}

export async function checkReleaseAccess(config: GitHubSettings) {
    try {
        await installation(config, "release");
    } catch {
        throw ApiError.forbidden(
            "GITHUB_RELEASE_ACCESS",
            "请检查发布 App 的私钥，并为此仓库安装具有 Contents 写入权限的发布 App",
        );
    }
}

export async function dispatch(
    config: GitHubSettings,
    workflow: string,
    inputs: Record<string, string>,
) {
    const data = await api(config, `/actions/workflows/${workflow}/dispatches`, "POST", {
        ref: config.ref,
        inputs,
    });
    return z.object({ workflow_run_id: z.number().int().positive() }).parse(data).workflow_run_id;
}

const runSchema = z.object({
    id: z.number(),
    event: z.literal("workflow_dispatch"),
    head_sha: z.string(),
    head_branch: z.string(),
    path: z.string(),
    run_attempt: z.number(),
    status: z.string(),
    conclusion: z.string().nullable(),
    repository: z.object({ id: z.number() }),
    display_title: z.string(),
});

export async function recoverDispatch(config: GitHubSettings, a: Approval, attempt = 1) {
    const args = new URLSearchParams({
        head_sha: a.commit,
        event: "workflow_dispatch",
        branch: a.ref,
        per_page: "100",
    });
    const data = await api(config, `/actions/workflows/${a.workflow}/runs?${args}`);
    const found = z
        .object({ workflow_runs: z.array(runSchema) })
        .parse(data)
        .workflow_runs.filter(
            (r) =>
                r.display_title === "apiv3-" + a.id + "-" + attempt &&
                r.head_sha === a.commit &&
                r.repository.id === a.repositoryId &&
                r.path === ".github/workflows/" + a.workflow,
        );
    if (found.length > 1) {
        throw ApiError.conflict("AMBIGUOUS_RUN", "找到多次构建，已停止");
    }
    return found[0]?.id;
}

export async function recoverFollowUp(config: GitHubSettings, workflow: string, request: string) {
    const query = new URLSearchParams({
        event: "workflow_dispatch",
        branch: config.ref,
        per_page: "100",
    });
    const data = await api(config, `/actions/workflows/${workflow}/runs?${query}`);
    const matches = z
        .object({ workflow_runs: z.array(runSchema) })
        .parse(data)
        .workflow_runs.filter(
            (run) =>
                run.display_title === "apiv3-followup-" + request &&
                run.head_branch === config.ref &&
                run.repository.id === config.repositoryId &&
                run.path === ".github/workflows/" + workflow,
        );
    if (matches.length > 1) {
        throw ApiError.conflict("AMBIGUOUS_RUN", "发现多个相同的发布后任务，请检查 GitHub Actions");
    }
    return matches[0]?.id;
}

export async function runComplete(
    config: GitHubSettings,
    id: number,
    workflow: string,
    commit?: string,
) {
    const r = runSchema.parse(await api(config, `/actions/runs/${id}`));
    if (
        r.id !== id ||
        r.repository.id !== config.repositoryId ||
        r.head_branch !== config.ref ||
        r.path !== ".github/workflows/" + workflow ||
        r.run_attempt !== 1 ||
        (
            commit && r.head_sha !== commit
        )
    ) {
        throw ApiError.conflict("UNEXPECTED_RUN", "工作流身份、提交或运行次数不匹配");
    }
    if (r.status !== "completed") {
        return false;
    }
    if (r.conclusion !== "success") {
        throw ApiError.conflict("BUILD_FAILED", "GitHub Actions 执行失败");
    }
    return true;
}

const releaseSchema = z.object({
    id: z.number(),
    draft: z.boolean(),
    prerelease: z.boolean(),
    tag_name: z.string(),
    target_commitish: z.string(),
    body: z.string().nullable(),
    assets: z.array(
        z.object({
            name: z.string(),
            size: z.number(),
            id: z.number().int().positive().optional(),
            digest: z.string().nullable(),
            state: z.string(),
        }),
    ),
});

async function tagSha(config: GitHubSettings, tag: string) {
    try {
        const result = await api(config, `/git/ref/tags/${tag}`);
        return z.object({ object: z.object({ type: z.literal("commit"), sha: z.string() }) })
            .parse(result)
            .object.sha;
    } catch (e) {
        if (e instanceof GitHubError && e.status === 404) {
            return null;
        }
        throw e;
    }
}

export async function publishRelease(
    config: GitHubSettings & Pick<AutomationSettings, "github">,
    a: Pick<Approval, "id" | "version" | "commit" | "changes" | "mode" | "publishGithub">,
    externalId: number | null,
    files: Array<{ meta: FileInfo; objectKey: string }>,
    saveId: (id: number) => Promise<void>,
    stageOnly = false,
) {
    if (!config.github || !a.publishGithub || a.mode !== "manual") {
        throw ApiError.forbidden();
    }
    const tag = "v" + a.version;
    const expected = files.filter((f) => f.meta.publish);
    if (!expected.length) {
        throw ApiError.conflict("EMPTY_ASSETS", "缺少发行附件");
    }
    const marker = `<!-- apiv3-${a.id} -->`;
    const gh = (path: string, method = "GET", body?: unknown) => api(
        config,
        path,
        method,
        body,
        "release",
    );
    const prior = await tagSha(config, tag);
    if (prior && (
        !externalId || prior !== a.commit
    )) {
        throw ApiError.conflict("TAG_CONFLICT", "发行标签已存在或不匹配");
    }
    const body = a.changes + "\n\n" + marker;
    if (!externalId) {
        const drafts = z
            .array(releaseSchema)
            .parse(await gh("/releases?per_page=100"))
            .filter((r) => r.tag_name === tag);
        if (
            drafts.length > 1 ||
            drafts.some((r) => r.body !== body || !r.draft || r.target_commitish !== a.commit)
        ) {
            throw ApiError.conflict("RELEASE_CONFLICT", "同名发行版已存在");
        }
        const draft =
            drafts[0] ??
            releaseSchema.parse(
                await gh("/releases", "POST", {
                    tag_name: tag,
                    name: tag,
                    target_commitish: a.commit,
                    body,
                    draft: true,
                    prerelease: config.github.prerelease,
                }),
            );
        externalId = draft.id;
        await saveId(draft.id);
    }
    const path = "/releases/" + externalId;
    const check = async (recover = false) => {
        const r = releaseSchema.parse(await gh(path));
        if (
            r.body !== body ||
            r.tag_name !== tag ||
            r.target_commitish !== a.commit ||
            r.prerelease !== config.github!.prerelease ||
            r.assets.some(
                (asset) =>
                    !(
                    recover &&
                    r.draft &&
                    asset.id &&
                    asset.state === "starter" &&
                    asset.size === 0 &&
                    expected.some((f) => f.meta.name === asset.name)
                    ) &&
                    !expected.some(
                        ({ meta }) =>
                    asset.name === meta.name &&
                    asset.size === meta.bytes &&
                    asset.digest === "sha256:" + meta.sha256 &&
                    asset.state === "uploaded",
                    ),
            )
        ) {
            throw ApiError.conflict("RELEASE_CONFLICT", "发行信息或文件摘要不符");
        }
        return r;
    };
    const existing = await check(true);
    for (const asset of existing.assets) {
        if (asset.state === "starter" && existing.draft && asset.id) {
            await gh("/releases/assets/" + asset.id, "DELETE");
        }
    }
    for (const { meta, objectKey } of expected) {
        if (existing.assets.some((asset) => asset.name === meta.name && asset.state
                                            === "uploaded")) {
            continue;
        }
        if (!existing.draft) {
            throw ApiError.conflict("MISSING_ATTACHMENT", "已发布的版本缺少附件");
        }
        const token = await installation(config, "release");
        const url = `https://uploads.github.com/repos/${config.repository}${path}/assets?name=${encodeURIComponent(
            meta.name,
        )}`;
        const init: RequestInit & { duplex: "half" } = {
            method: "POST",
            redirect: "error",
            duplex: "half",
            signal: AbortSignal.timeout(600_000),
            headers: {
                ...headers(token),
                "content-length": String(meta.bytes),
                "content-type": "application/octet-stream",
            },
            body: await readObjectStream({ key: objectKey }),
        };
        const r = await fetch(url, init);
        if (!r.ok) {
            throw new GitHubError(r.status);
        }
        await r.body?.cancel();
    }
    const ready = await check();
    const currentTag = await tagSha(config, tag);
    if (ready.assets.length !== expected.length || (
        currentTag && currentTag !== a.commit
    )) {
        throw ApiError.conflict("RELEASE_CONFLICT", "附件数量或标签指向不符");
    }
    if (stageOnly) {
        return;
    }
    if (ready.draft) {
        await gh(path, "PATCH", {
            draft: false,
            make_latest: config.github.prerelease
                ? "false"
                : "true",
        });
    }
    if ((
            await check()
        ).draft || (
            await tagSha(config, tag)
        ) !== a.commit) {
        throw ApiError.conflict("RELEASE_UNCONFIRMED", "GitHub 发布结果不符");
    }
}
