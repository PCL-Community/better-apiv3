import * as env from "@/infrastructure/env";
import * as storage from "@/infrastructure/storage/s3";
import { getSourceVersion, publishRelease, recoverFollowUp } from "@/modules/automation/github";
import { sha256 } from "@/modules/automation/protocol";
import { decodeJwt } from "jose";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const repo = { repository: "example/app", ref: "main", workflow: "build.yml" };
const settings = {
    ...repo,
    repositoryId: 995,
    github: { prerelease: true, followUps: [] },
};
let directory: string;

function installed(release: boolean) {
    return Response.json({
        id: 34,
        app_id: release
            ? 16
            : 15,
        app_slug: release
            ? "release"
            : "build",
        suspended_at: null,
        permissions: {
            actions: "write",
            contents: release
                ? "write"
                : "read",
        },
    });
}

beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "apiv3-app-"));
    const privateKeyFile = join(directory, "app.pem");
    const app = { appId: 15, slug: "build", privateKeyFile };
    const releaseKey = join(directory, "release.pem");
    const path = join(directory, "apps.json");
    const key = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
    await writeFile(privateKeyFile, key.export({ format: "pem", type: "pkcs8" }), { mode: 0o600 });
    await writeFile(releaseKey, key.export({ format: "pem", type: "pkcs8" }), { mode: 0o600 });
    await writeFile(
        path,
        JSON.stringify({
            build: app,
            release: { appId: 16, slug: "release", privateKeyFile: releaseKey },
        }),
    );
    vi.spyOn(env, "getEnv").mockReturnValue({ ...env.getEnv(), AUTOMATION_GITHUB_APPS_FILE: path });
});

afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await rm(directory, { recursive: true, force: true });
});

it("recovers only the matching follow-up dispatch and stops on ambiguous matches", async () => {
    const request = randomUUID();
    const run = {
        id: 35,
        event: "workflow_dispatch",
        head_sha: "a".repeat(40),
        head_branch: settings.ref,
        path: ".github/workflows/notify.yml",
        run_attempt: 1,
        status: "in_progress",
        conclusion: null,
        repository: { id: settings.repositoryId },
        display_title: "apiv3-followup-" + request,
    };
    const runs = [
        run,
        { ...run, id: 36, head_branch: "other" },
        { ...run, id: 37, display_title: "another" },
    ];
    vi.stubGlobal("fetch", async (url: string) => {
        const { pathname } = new URL(url);
        if (pathname.endsWith("/installation")) {
            return installed(false);
        }
        if (pathname === "/app/installations/34/access_tokens") {
            return Response.json({ token: "test", expires_at: new Date().toISOString() });
        }
        expect(pathname).toBe("/repos/example/app/actions/workflows/notify.yml/runs");
        return Response.json({ workflow_runs: runs });
    });
    expect(await recoverFollowUp(settings, "notify.yml", request)).toBe(35);
    runs.push({ ...run, id: 38 });
    await expect(recoverFollowUp(settings, "notify.yml", request)).rejects.toMatchObject({
        code: "AMBIGUOUS_RUN",
    });
});

it(
    "resumes a GitHub draft and only publishes after GitHub confirms the expected file digest",
    async () => {
        const plan = {
            id: randomUUID(),
            commit: "a".repeat(40),
            version: "1.0.0-beta.1",
            changes: "Test",
            mode: "manual",
            publishGithub: true,
        } as const;
        const bytes = Buffer.from("package");
        const meta = {
            name: "app.tar.gz",
            publish: true,
            bytes: bytes.length,
            sha256: sha256(bytes),
        };
        let draft = true;
        let assetDigest = "sha256:" + "0".repeat(64);
        let savedId: number | null = null;
        let uploads = 0;
        let drafts = 0;
        let publications = 0;
        const release = () => (
            {
                id: 27,
                draft,
                target_commitish: plan.commit,
                tag_name: "v" + plan.version,
                prerelease: true,
                body: plan.changes + "\n\n<!-- apiv3-" + plan.id + " -->",
                assets: uploads
                    ? [
                        {
                            name: meta.name,
                            size: bytes.length,
                            digest: assetDigest,
                            state: "uploaded",
                        },
                    ]
                    : [],
            }
        );
        vi.spyOn(storage, "readObjectStream")
            .mockImplementation(async () => new Response(bytes).body!);
        vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
            const { pathname, hostname } = new URL(url);
            if (pathname.endsWith("/installation")) {
                const jwt = new Headers(init.headers).get("authorization")!.split(" ")[1]!;
                return installed(decodeJwt(jwt).iss === "16");
            }
            if (pathname === "/app/installations/34/access_tokens") {
                return Response.json({ token: "test", expires_at: new Date().toISOString() });
            }
            if (pathname.endsWith("/git/ref/tags/v" + plan.version)) {
                return draft
                    ? new Response(null, { status: 404 })
                    : Response.json({ object: { type: "commit", sha: plan.commit } });
            }
            if (pathname.endsWith("/releases")) {
                if (init.method === "GET") {
                    return Response.json([]);
                }
                expect(JSON.parse(String(init.body))).toMatchObject({
                    draft: true,
                    target_commitish: plan.commit,
                });
                drafts++;
                return Response.json(release());
            }
            if (pathname.endsWith("/releases/27/assets")) {
                expect(hostname).toBe("uploads.github.com");
                expect(sha256(new Uint8Array(await new Response(init.body).arrayBuffer())))
                    .toBe(meta.sha256);
                uploads++;
                return Response.json({});
            }
            if (pathname.endsWith("/releases/27")) {
                if (init.method === "PATCH") {
                    expect(JSON.parse(String(init.body))).toEqual({
                        draft: false,
                        make_latest: "false",
                    });
                    publications++;
                    draft = false;
                }
                return Response.json(release());
            }
            throw new Error("Unexpected GitHub request");
        });
        const publish = () =>
            publishRelease(settings, plan, savedId, [{ objectKey: "object", meta }], async (id) => {
                savedId = id;
            });
        await expect(publish()).rejects.toMatchObject({ code: "RELEASE_CONFLICT" });
        expect(publications).toBe(0);
        expect(savedId).toBe(27);
        assetDigest = "sha256:" + meta.sha256;
        await publish();
        await publish();
        expect({ drafts, uploads, publications }).toEqual({
            drafts: 1,
            uploads: 1,
            publications: 1,
        });
    },
);

it(
    "reads the numeric code and base from the exact source revision through JSON pointers",
    async () => {
        const commit = "7a".repeat(20);
        const schedule = {
            versionFile: "resources/build.json",
            basePointer: "/v~1b/base",
            codePointer: "/v~1b/~0code",
            suffix: "nightly",
            cron: "0 3 * * *",
            timezone: "UTC",
        };
        let code: number | string = 524;
        vi.stubGlobal("fetch", async (url: string) => {
            if (new URL(url).pathname.endsWith("/installation")) {
                return installed(false);
            }
            if (new URL(url).pathname === "/app/installations/34/access_tokens") {
                return Response.json({ token: "test", expires_at: new Date().toISOString() });
            }
            expect(url).toBe(
                `https://api.github.com/repos/example/app/contents/resources/build.json?ref=${commit}`,
            );
            const source = Buffer.from(
                JSON.stringify({
                    "v/b": {
                        base: "2.15.1",
                        "~code": code,
                    },
                }),
            );
            return Response.json({
                type: "file",
                encoding: "base64",
                size: source.length,
                content: source.toString("base64"),
            });
        });
        await expect(getSourceVersion(settings, commit, schedule)).resolves.toEqual({
            base: "2.15.1",
            code: 524,
        });
        code = "525";
        await expect(getSourceVersion(settings, commit, schedule)).rejects.toMatchObject({
            code: "INVALID_SOURCE_VERSION",
        });
    },
);
