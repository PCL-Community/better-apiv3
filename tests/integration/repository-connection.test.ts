import * as env from "@/infrastructure/env";
import { getBuildProfile } from "@/modules/automation/profile";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createTestAdminApp, jsonHeaders, makeSession } from "../helpers/app";
import {
    addGithubAccount,
    addMember,
    createOrganization,
    createProject,
    createUser,
    truncateAll,
} from "../helpers/db";

const org = randomUUID(),
    projectId = randomUUID();
const url = `/api/v3/organizations/${org}/projects/${projectId}/automation/repository`;
const owner = createTestAdminApp(makeSession({ userId: "owner" }));
const repo = {
    id: 77,
    full_name: "demo/client",
    default_branch: "main",
    archived: false,
    disabled: false,
};
const install = {
    id: 42,
    app_id: 11,
    app_slug: "build-example",
    suspended_at: null,
    permissions: { actions: "write", contents: "read" },
};
const commit = "c".repeat(40);
const input = { repository: repo.full_name, ref: "dev", github: false };
const connect = (body: unknown = input) =>
    owner.request(url, { method: "PUT", headers: jsonHeaders, body: JSON.stringify(body) });
let directory: string;
let admin: boolean;
let protectedBranch: boolean;
let missingFile: boolean;
let invalidWorkflow: boolean;
let partial: boolean;
let outsideId: number;
let tokens: unknown[];
let calls: string[];

function file(doc: unknown) {
    const bytes = Buffer.from(JSON.stringify(doc));
    return Response.json({
        type: "file",
        encoding: "base64",
        size: bytes.length,
        content: bytes.toString("base64"),
    });
}

beforeEach(async () => {
    await truncateAll();
    await createOrganization({ id: org, name: "Demo", slug: "demo" });
    for (const role of ["owner", "maintainer"] as const) {
        await createUser({ id: role, name: role, email: role + "@example.test" });
        await addMember({ organizationId: org, userId: role, role });
    }
    await addGithubAccount({ id: randomUUID(), userId: "owner", githubId: "512" });
    await createProject({ id: projectId, organizationId: org, slug: "client" });
    directory = await mkdtemp(join(tmpdir(), "apiv3-connection-"));
    const privateKeyFile = join(directory, "build.pem"),
        path = join(directory, "apps.json");
    const key = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
    await writeFile(privateKeyFile, key.export({ format: "pem", type: "pkcs1" }), { mode: 0o600 });
    await writeFile(
        path,
        JSON.stringify({ build: { appId: 11, slug: "build-example", privateKeyFile } }),
    );
    vi.spyOn(env, "getEnv").mockReturnValue({ ...env.getEnv(), AUTOMATION_GITHUB_APPS_FILE: path });
    tokens = [];
    calls = [];
    admin = true;
    protectedBranch = true;
    missingFile = false;
    partial = false;
    invalidWorkflow = false;
    outsideId = 512;
    vi.stubGlobal("fetch", async (raw: string, init: RequestInit) => {
        const { origin, pathname, searchParams } = new URL(raw);
        expect(origin).toBe("https://api.github.com");
        calls.push(pathname);
        switch (pathname) {
            case "/app":
                return Response.json({ id: 11, slug: "build-example" });
            case "/app/installations":
                return Response.json(
                    partial
                        ? [{ ...install, id: 43, permissions: { contents: "read" } }, install]
                        : [install],
                );
            case "/repos/demo/client/installation":
                return Response.json(install);
            case "/app/installations/42/access_tokens":
                tokens.push(JSON.parse(String(init.body)));
                return Response.json({ token: "private", expires_at: "2030-01-01T00:00:00Z" });
            case "/user/512":
                return Response.json({ id: 512, login: "signed-in" });
            case "/installation/repositories":
                return Response.json({
                    total_count: 3,
                    repositories: [
                        repo,
                        { ...repo, id: 88, full_name: "private/other" },
                        { ...repo, id: 99, archived: true },
                    ],
                });
            case "/repos/demo/client":
                return Response.json(repo);
            case "/repos/demo/client/collaborators/signed-in/permission":
                return Response.json({
                    permission: admin
                        ? "admin"
                        : "write", user: { id: outsideId },
                });
            case "/repos/private/other/collaborators/signed-in/permission":
                if (partial) {
                    return new Response(null, { status: 403 });
                }
                return Response.json({ permission: "read", user: { id: 512 } });
            case "/repos/demo/client/branches":
                expect(searchParams.get("protected")).toBe("true");
                return Response.json([
                    { name: "dev", protected: true },
                    { name: "unsafe", protected: false },
                ]);
            case "/repos/demo/client/branches/dev":
                return Response.json({ protected: protectedBranch, commit: { sha: commit } });
            case "/repos/demo/client/contents/.apiv3/release.yml":
                if (missingFile) {
                    return new Response(null, { status: 404 });
                }
                expect(searchParams.get("ref")).toBe(commit);
                return file({
                    version: 1,
                    build: {
                        workflow: "release.yml",
                        versionFile: "version.json",
                        basePointer: "/base",
                        codePointer: "/code",
                    },
                    platforms: {
                        linux: {
                            architectures: ["x64"],
                            packages: ["tar-gz", "deb", "rpm"],
                            direct: "tar-gz",
                        },
                    },
                });
            case "/repos/demo/client/contents/version.json":
                expect(searchParams.get("ref")).toBe(commit);
                return file({ base: "1.0.0", code: 12 });
            case "/repos/demo/client/contents/.github/workflows/release.yml":
                expect(searchParams.get("ref")).toBe(commit);
                return file(
                    invalidWorkflow
                        ? { on: "push" }
                        : {
                            on: {
                                workflow_dispatch: {
                                    inputs: Object.fromEntries(
                                        [
                                            "plan_id",
                                            "expected_sha",
                                            "channel",
                                            "version",
                                            "version_code",
                                            "build_spec",
                                            "plan_sha256",
                                        ].map((name) => [name, { type: "string" }]),
                                    ),
                                },
                            },
                        },
                );
            case "/repos/demo/client/actions/workflows/release.yml":
                return Response.json({ state: "active" });
            default:
                throw new Error(pathname);
        }
    });
});
afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await rm(directory, { recursive: true, force: true });
});

it(
    "discovers installed repositories only for their GitHub admins and limits branch and build tokens",
    async () => {
        const response = await owner.request(url);
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({
            profile: null,
            apps: { build: "build-example" },
            options: [{ repository: repo.full_name, repositoryId: 77, defaultBranch: "main" }],
            truncated: false,
        });
        expect(await (
            await owner.request(url + "/branches?repository=demo%2Fclient")
        ).json()).toEqual({
            branches: ["dev"],
            truncated: false,
        });
        expect((
            await connect()
        ).status).toBe(200);
        expect(await getBuildProfile(projectId)).toMatchObject({
            ...input,
            repositoryId: 77,
            commit,
            baseline: { base: "1.0.0", code: 12 },
            repositories: ["apt", "rpm"],
        });
        expect(tokens).toEqual([
            { permissions: { metadata: "read" } },
            { permissions: { metadata: "read" } },
            { permissions: { contents: "read" }, repository_ids: [77] },
            { permissions: { metadata: "read" } },
            { permissions: { actions: "write", contents: "read" }, repository_ids: [77] },
        ]);
    },
);

it(
    "rechecks the durable account and permissions on import, including direct repository entry",
    async () => {
        await owner.request(url);
        admin = false;
        expect((
            await connect()
        ).status).toBe(403);
        admin = true;
        outsideId = 404;
        expect((
            await connect()
        ).status).toBe(403);
        expect((
            await owner.request(url + "/branches?repository=demo%2Fclient")
        ).status).toBe(403);
        expect(calls.some((p) => p.includes("/branches"))).toBe(false);
        expect(await getBuildProfile(projectId)).toBeNull();
    },
);

it(
    "keeps an imported profile when the branch loses protection or its descriptor is missing",
    async () => {
        expect((
            await connect()
        ).status).toBe(200);
        const saved = await getBuildProfile(projectId);
        protectedBranch = false;
        expect(await (
            await connect()
        ).json()).toMatchObject({ code: "UNPROTECTED_REF" });
        protectedBranch = true;
        missingFile = true;
        expect(await (
            await connect()
        ).json()).toMatchObject({ code: "BUILD_DESCRIPTOR_MISSING" });
        missingFile = false;
        invalidWorkflow = true;
        expect(await (
            await connect()
        ).json()).toMatchObject({ code: "BUILD_WORKFLOW_INVALID" });
        expect(await getBuildProfile(projectId)).toEqual(saved);
    },
);

it(
    "retains accessible repositories when another installation or repository is restricted",
    async () => {
        partial = true;
        expect(await (
            await owner.request(url)
        ).json()).toMatchObject({
            options: [{ repository: repo.full_name }],
            truncated: true,
        });
    },
);

it("keeps imported targets even before the first channel is configured", async () => {
    expect((
        await connect()
    ).status).toBe(200);
    const profile = await getBuildProfile(projectId);
    const path = url.replace("/automation/repository", "/targets/" + profile!.targetIds[0]);
    const response = await owner.request(path, { method: "DELETE", headers: jsonHeaders });
    expect(await response.json()).toMatchObject({ code: "TARGET_IN_USE" });
});

it(
    "rejects non-owners, unconfigured releases and spoofed repository ids before accessing GitHub",
    async () => {
        const maintainer = createTestAdminApp(makeSession({ userId: "maintainer" }));
        expect((
            await maintainer.request(url)
        ).status).toBe(403);
        expect((
            await maintainer.request(url + "/branches?repository=demo%2Fclient")
        ).status).toBe(403);
        expect((
            await connect({ ...input, repositoryId: 222 })
        ).status).toBe(400);
        expect(await (
            await connect({ ...input, github: true })
        ).json()).toMatchObject({
            code: "GITHUB_APP_MISSING",
        });
        vi.mocked(env.getEnv)
            .mockReturnValue({ ...env.getEnv(), AUTOMATION_GITHUB_APPS_FILE: undefined });
        expect(await (
            await owner.request(url)
        ).json()).toEqual({
            apps: null,
            options: [],
            profile: null,
            truncated: false,
        });
        expect(calls).toHaveLength(0);
    },
);
