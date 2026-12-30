import * as runtime from "@/infrastructure/config";
import { getDb } from "@/infrastructure/db";
import {
    automationChannels,
    automationPendingObjects,
    automationPlans,
    buildProfiles,
    releaseNotes,
    releases,
} from "@/infrastructure/db/schema";
import { ApiError } from "@/infrastructure/http/errors";
import { checkStorageQuota } from "@/infrastructure/storage/quota";
import * as storage from "@/infrastructure/storage/s3";
import * as github from "@/modules/automation/github";
import { headType, sha256 } from "@/modules/automation/protocol";
import * as connections from "@/modules/automation/repository";
import { createMachineApp } from "@/modules/automation/routes";
import { automationTick } from "@/modules/automation/runner";
import {
    channelSettings,
    currentUpdates,
    propose,
    publicationHistory,
    releasePlans,
} from "@/modules/automation/service";
import { updateMember } from "@/modules/organizations/service";
import { createPublicApp } from "@/server/public-app";
import { eq } from "drizzle-orm";
import { SignJWT } from "jose";
import { constants, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanupNightlies } from "../../worker/processors/cleanup-nightly";
import { createTestAdminApp, jsonHeaders, makeSession } from "../helpers/app";
import {
    addChannel,
    addMember,
    addTarget,
    createOrganization,
    createProject,
    createUser,
    truncateAll,
} from "../helpers/db";

const issuer = generateKeyPairSync("rsa", { modulusLength: 2048 });
vi.mock("jose", async (importOriginal) => ({
    ...(await importOriginal<typeof import("jose")>()),
    createRemoteJWKSet: () => async () => issuer.publicKey,
}));
const operator = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const approvalKey = operator.publicKey.export({ format: "der", type: "spki" }).toString("base64");
const ml = generateKeyPairSync("ml-dsa-87");
const rsa = generateKeyPairSync("rsa", { modulusLength: 4096 });
const keys = [ml, rsa].map(({ publicKey }, i) => {
    const bytes = publicKey.export({ format: "der", type: "spki" });
    return {
        keyid: sha256(bytes),
        spkiBase64: bytes.toString("base64"),
        algorithm: i ? "rsa-4096-pss-sha512" : "ml-dsa-87",
    };
});
const tokens = [randomUUID(), randomUUID()];
const repository = "sample/app";
const commit = "d".repeat(40);
const schedule = {
    cron: "17 3 * * *",
    timezone: "Asia/Shanghai",
    versionFile: "resources/version.json",
    basePointer: "/version/base",
    codePointer: "/version/code",
    suffix: "preview",
};
const organizationId = randomUUID();
const projectId = randomUUID();
const scope = { organizationId, projectId };
const admin = createTestAdminApp(makeSession({ userId: "owner" }));
const base = `/api/v3/organizations/${organizationId}/projects/${projectId}/automation`;
const machine = createMachineApp();
const publicApi = createPublicApp();
const auth = (i: number) => ({ authorization: `Bearer ${tokens[i]}` });
const channelPath = "/v3/sample/app/channels/preview/head";
const target = { platform: "windows", arch: "x64", packageFormat: "portable" } as const;
let channelId: string;
let targetId: string;

function limitStorage(maxStorage: number) {
    const config = runtime.getConfig();
    return vi.spyOn(runtime, "getConfig").mockReturnValue({
        ...config,
        project: { ...config.project, maxStorage },
    });
}

function settings() {
    return {
        repository,
        repositoryId: 77,
        ref: "main",
        workflow: "release.yml",
        epoch: 1,
        policyVersion: 1,
        keys,
        signerTokenHashes: tokens.map((t) => sha256(t)),
        approvalKeys: [approvalKey],
        targetIds: [targetId],
        lifetimeHours: 48,
        renewHours: 24,
        schedule: null,
        github: null,
        enabled: true,
    };
}

const post = (path: string, data: unknown, method = "POST") =>
    admin.request(base + path, {
        method,
        headers: jsonHeaders,
        body: JSON.stringify(data),
    });

function mockRepository(rule: "stable" | "nightly") {
    const { versionFile, basePointer, codePointer } = schedule;
    const build = { workflow: "release.yml", versionFile, basePointer, codePointer };
    const spec = {
        version: 1,
        build,
        channels: { preview: rule },
        platforms: {
            windows: {
                architectures: ["x64"],
                packages: ["portable"],
                direct: "portable",
            },
        },
    };
    vi.spyOn(connections, "authorizeRepository").mockResolvedValue({
        repository,
        repositoryId: 77,
        defaultBranch: "main",
    });
    vi.spyOn(github, "api").mockImplementation(async (_, path) =>
        path.includes("/contents/")
            ? {
                  type: "file",
                  encoding: "base64",
                  content: Buffer.from(
                      JSON.stringify(
                          path.includes(".github/workflows/")
                              ? {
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
                                }
                              : spec,
                      ),
                  ).toString("base64"),
              }
            : { state: "active" },
    );
    return {
        build,
        reload: () => post("/repository", { repository, ref: "main", github: false }, "PUT"),
    };
}

async function proposal(version: string) {
    const response = await post(`/${channelId}/propose`, { version, changes: "notes" });
    expect(response.status).toBe(200);
    return ((await response.json()) as { approval: string }).approval;
}

function publishApproval(approval: string) {
    const approvalSig = sign("sha256", Buffer.from(approval), {
        key: operator.privateKey,
        dsaEncoding: "ieee-p1363",
    }).toString("base64");
    return post(`/${channelId}/publish`, { approval, approvalSig, approvalKey });
}

async function buildUpload(approval: string, distribute = false, name = "app.exe") {
    const { id } = JSON.parse(approval) as { id: string };
    const file = Buffer.from("MZ mock executable");
    const metadata = JSON.stringify({
        name,
        sha256: sha256(file),
        bytes: file.length,
        publish: distribute,
        target: { ...target, format: "single_file" },
    });
    const jwt = await new SignJWT({
        repository,
        repository_id: "77",
        sha: commit,
        ref: "refs/heads/main",
        ref_protected: "true",
        event_name: "workflow_dispatch",
        run_id: "99",
        run_attempt: "1",
        workflow_sha: commit,
        workflow_ref: `${repository}/.github/workflows/release.yml@refs/heads/main`,
    })
        .setProtectedHeader({ alg: "RS256" })
        .setIssuer("https://token.actions.githubusercontent.com")
        .setAudience(`apiv3:v1:${id}:${sha256(approval)}:${sha256(metadata)}`)
        .setJti(randomUUID())
        .setIssuedAt()
        .setExpirationTime("5m")
        .sign(issuer.privateKey);
    const put = (meta: string, bytes = file) =>
        machine.request(`/api/v3/automation/plans/${id}/files`, {
            method: "PUT",
            headers: {
                "content-length": String(file.length),
                authorization: `Bearer ${jwt}`,
                "x-artifact-metadata": Buffer.from(meta).toString("base64url"),
            },
            body: new Uint8Array(bytes),
        });
    return { file, metadata, put, key: `automation/${projectId}/${sha256(file)}/${name}` };
}

async function expectProtected(id: string, operation: string) {
    const [channel] = await channelSettings(projectId, channelId);
    expect(channel).toMatchObject({ busy: true, disableBlocked: true });
    expect(await releasePlans(projectId, { id })).toMatchObject([{ operation }]);
    expect((await post(`/${channelId}/plans/${id}/cancel`, {})).status).toBe(409);
    expect(
        (await post(`/${channelId}`, { ...channel!.settings, enabled: false }, "PUT")).status,
    ).toBe(409);
}

describe.skipIf(!process.env.S3_ENDPOINT)("channel release automation", () => {
    beforeEach(async () => {
        await truncateAll();
        await createUser({ id: "owner", name: "Owner", email: "owner@example.test" });
        await createOrganization({ id: organizationId, name: "Sample", slug: "sample" });
        await addMember({ organizationId, userId: "owner", role: "owner" });
        await createProject({
            id: projectId,
            organizationId,
            slug: "app",
            defaultLocale: "pt-BR",
            supportedLocales: ["pt-BR", "fr-CA"],
        });
        channelId = (await addChannel({ ...scope, slug: "preview" })).id;
        targetId = (await addTarget({ ...scope, ...target })).id;
        await addTarget({ ...scope, platform: "linux", arch: "arm64", packageFormat: "tar-gz" });
        await getDb()
            .insert(buildProfiles)
            .values({
                projectId,
                profile: {
                    repository,
                    repositoryId: 77,
                    ref: "main",
                    workflow: "release.yml",
                    reusableWorkflows: [],
                    followUps: ["notify.yml"],
                    followUpInputs: { "notify.yml": {} },
                    github: true,
                    sparkle: false,
                    commit,
                    baseline: { base: "2.15.1", code: 524 },
                    targetIds: [targetId],
                    repositories: [],
                    channels: {},
                    versionFile: schedule.versionFile,
                    basePointer: schedule.basePointer,
                    codePointer: schedule.codePointer,
                },
            });
        vi.spyOn(github, "checkReleaseAccess").mockResolvedValue();
        vi.spyOn(github, "getHead").mockResolvedValue(commit);
        vi.spyOn(github, "getSourceVersion").mockResolvedValue({ base: "2.15.1", code: 524 });
        vi.spyOn(github, "dispatch").mockResolvedValue(99);
        vi.spyOn(github, "runComplete").mockResolvedValue(true);
    });
    afterEach(() => vi.restoreAllMocks());

    it("publishes immutable offline authorization and refuses replay or replacement roots", async () => {
        expect((await post(`/${channelId}`, settings(), "PUT")).status).toBe(200);
        const firstApproval = await proposal("1.2.3");
        const firstId = JSON.parse(firstApproval).id;
        expect((await publishApproval(firstApproval)).status).toBe(200);
        const db = getDb();
        await db.update(automationPlans).set({ state: "published", publishedAt: new Date() });
        await db.update(automationChannels).set({
            currentId: firstId,
            signedHead: {
                payloadType: headType,
                payload: Buffer.from(JSON.stringify({ epoch: 1, policyVersion: 1 })).toString(
                    "base64",
                ),
                signatures: keys.map((k) => ({ keyid: k.keyid, sig: "AAAA" })),
            },
        });
        expect(
            (await post(`/${channelId}`, { ...settings(), policyVersion: 2 }, "PUT")).status,
        ).toBe(200);
        const nextChannel = await addChannel({ ...scope, slug: "nightly" });
        const nextKeys = [
            generateKeyPairSync("ml-dsa-87"),
            generateKeyPairSync("rsa", { modulusLength: 4096 }),
        ].map(({ publicKey }, i) => {
            const der = publicKey.export({ format: "der", type: "spki" });
            return {
                algorithm: keys[i]!.algorithm,
                spkiBase64: der.toString("base64"),
                keyid: sha256(der),
            };
        });
        expect(
            (
                await post(
                    `/${nextChannel.id}`,
                    {
                        ...settings(),
                        schedule,
                        keys: nextKeys,
                        signerTokenHashes: tokens.map((t) => sha256(`${t}next`)),
                    },
                    "PUT",
                )
            ).status,
        ).toBe(200);
        const buildId = randomUUID();
        await db.insert(releases).values({
            ...scope,
            id: buildId,
            version: `1.2.3-nightly.${commit.slice(0, 12)}`,
            versionCode: 525,
            versionCommit: commit,
        });
        await db.insert(automationPlans).values({
            id: buildId,
            channelId: nextChannel.id,
            revision: 1,
            state: "signing",
            approval: JSON.stringify({
                ...JSON.parse(firstApproval),
                id: buildId,
                channelId: nextChannel.id,
                mode: "scheduled",
                baselineRelease: firstId,
            }),
            scheduledCommit: commit,
            signatures: [{ keyid: nextKeys[0]!.keyid, sig: "AAAA" }],
        });
        const { policies } = (await (await admin.request(base)).json()) as { policies: unknown[] };
        const create = (revision: number) => {
            const pairs = [
                generateKeyPairSync("ml-dsa-87"),
                generateKeyPairSync("rsa", { modulusLength: 4096 }),
            ];
            const roots = pairs.map(({ publicKey }, i) => {
                const der = publicKey.export({ format: "der", type: "spki" });
                return {
                    algorithm: keys[i]!.algorithm,
                    spkiBase64: der.toString("base64"),
                    keyid: sha256(der),
                };
            });
            const payloadType = "application/vnd.apiv3.channel-policy.v1+json";
            const raw = Buffer.from(
                JSON.stringify({
                    version: 1,
                    revision,
                    expiresAt: new Date(Date.now() + 86400000).toISOString(),
                    policies,
                }),
            );
            const message = Buffer.concat([
                Buffer.from(`DSSEv1 ${payloadType.length} ${payloadType} ${raw.length} `),
                raw,
            ]);
            const signatures = pairs.map(({ privateKey }, i) => ({
                keyid: roots[i]!.keyid,
                sig: (i
                    ? sign("sha512", message, {
                          key: privateKey,
                          padding: constants.RSA_PKCS1_PSS_PADDING,
                          saltLength: 64,
                      })
                    : sign(null, message, privateKey)
                ).toString("base64"),
            }));
            return {
                fingerprints: roots.map((r) => r.keyid),
                bundle: {
                    roots,
                    delegation: { payloadType, payload: raw.toString("base64"), signatures },
                },
            };
        };
        const data = create(1);
        expect(await (await post("/delegation", data, "PUT")).json()).toMatchObject({
            code: "BASELINE_IN_USE",
        });
        await db
            .update(automationPlans)
            .set({ state: "published", publishedAt: new Date() })
            .where(eq(automationPlans.id, buildId));
        const saved = await post("/delegation", data, "PUT");
        expect(saved.status).toBe(200);
        const { digest } = (await saved.json()) as { digest: string };
        const result = await publicApi.request(`/v3/sample/app/delegations/${digest}.json`);
        expect(sha256(await result.text())).toBe(digest);
        expect((await post("/delegation", data, "PUT")).ok).toBe(false);
        expect((await post("/delegation", create(2), "PUT")).ok).toBe(false);
    }, 60000);

    it("checks follow-up inputs and requires a policy increase when adding a build target", async () => {
        const [row] = await getDb().select().from(buildProfiles);
        const extra = await addTarget({ ...scope, ...target, arch: "arm64" });
        await getDb()
            .update(buildProfiles)
            .set({
                profile: {
                    ...row!.profile,
                    targetIds: [targetId, extra.id],
                    followUpInputs: {
                        "notify.yml": {
                            destination: {
                                type: "choice",
                                required: true,
                                options: ["public"],
                            },
                        },
                    },
                },
            });
        const save = (inputs: Record<string, string>, targetIds: string[], policyVersion = 1) =>
            post(
                `/${channelId}`,
                {
                    ...settings(),
                    targetIds,
                    policyVersion,
                    github: {
                        prerelease: false,
                        followUps: [{ workflow: "notify.yml", inputs }],
                    },
                },
                "PUT",
            );
        for (const inputs of [{}, { destination: "invalid" }] as Record<string, string>[]) {
            expect(await (await save(inputs, [targetId])).json()).toMatchObject({
                code: "BUILD_FOLLOW_UP_INPUTS",
            });
        }
        const valid = { destination: "public" };
        expect((await save(valid, [targetId])).status).toBe(200);
        await getDb().update(automationChannels).set({ lastCommit: commit });
        expect(await (await save(valid, [targetId, extra.id])).json()).toMatchObject({
            code: "BUILD_POLICY_UPDATE",
        });
        expect((await save(valid, [targetId, extra.id], 2)).status).toBe(200);
    });

    it("keeps the original creation time when a release draft is edited", async () => {
        const body = { channelId, version: "2.15.2", translations: { "pt-BR": "notas" } };
        const original = await (await post("/drafts", body)).json();
        const updated = await (
            await post("/drafts", {
                ...body,
                id: original.id,
                revision: original.revision,
                version: "2.15.3",
            })
        ).json();
        expect(original.createdAt).toEqual(expect.any(String));
        expect(updated).toMatchObject({
            createdAt: original.createdAt,
            revision: 2,
            version: "2.15.3",
        });
    });

    it("does not dispatch a revoked approval after the publisher regains access", async () => {
        await createUser({ id: "second", name: "Second", email: "second@example.test" });
        await addMember({ organizationId, userId: "second", role: "owner" });
        expect((await post(`/${channelId}`, settings(), "PUT")).status).toBe(200);
        const approval = await proposal("1.2.3");
        const { id } = JSON.parse(approval);
        expect((await publishApproval(approval)).status).toBe(200);
        await updateMember("second", organizationId, "owner", { role: "viewer" }, null);
        await updateMember("second", organizationId, "owner", { role: "owner" }, null);
        await automationTick();
        expect(github.dispatch).not.toHaveBeenCalled();
        expect(await releasePlans(projectId, { id })).toMatchObject([
            { state: "failed", retryable: false },
        ]);
        expect((await post(`/${channelId}/plans/${id}/retry`, {})).status).toBe(409);
        const fresh = await proposal("1.2.3");
        expect((await publishApproval(fresh)).status).toBe(200);
        await automationTick();
        expect(github.dispatch).toHaveBeenCalledTimes(1);
    });

    it("converts a draft to one release and isolates a retry from its failed build", async () => {
        expect(
            (
                await post(
                    `/${channelId}`,
                    {
                        ...settings(),
                        versionRule: "semver",
                        baseline: { base: "2.15.1", code: 524 },
                    },
                    "PUT",
                )
            ).status,
        ).toBe(200);
        const body = {
            channelId,
            version: "2.15.2",
            translations: { "pt-BR": "notas", "fr-CA": "texte" },
        };
        const { id, revision } = (await (await post("/drafts", body)).json()) as {
            id: string;
            revision: number;
        };
        const input = {
            id,
            draftRevision: revision,
            version: body.version,
            translations: body.translations,
            changes: "notas",
            commit,
        };
        const { approval } = (await (await post(`/${channelId}/propose`, input)).json()) as {
            approval: string;
        };
        expect(JSON.parse(approval)).toMatchObject({ id, versionCode: 525 });
        const approvalSig = sign("sha256", Buffer.from(approval), {
            key: operator.privateKey,
            dsaEncoding: "ieee-p1363",
        }).toString("base64");
        expect(
            (await post(`/${channelId}/publish`, { approval, approvalSig, approvalKey })).status,
        ).toBe(200);
        expect((await post("/drafts", { ...body, id, revision })).status).toBe(409);
        await automationTick();
        const { metadata, put, key } = await buildUpload(approval);
        expect((await put(metadata)).status).toBe(200);
        expect(await storage.headObject({ key })).not.toBeNull();
        vi.mocked(github.runComplete).mockRejectedValueOnce(
            ApiError.conflict("BUILD_FAILED", "build failed"),
        );
        await getDb()
            .update(automationPlans)
            .set({ nextTick: new Date(0) });
        await automationTick();
        expect((await post(`/${channelId}/plans/${id}/retry`, {})).status).toBe(200);
        expect(await storage.headObject({ key })).toBeNull();
        vi.mocked(github.dispatch).mockResolvedValue(100);
        await automationTick();
        expect(await releasePlans(projectId)).toMatchObject([
            { id, runId: 100, pastRuns: [99], buildNumber: 2, state: "building" },
        ]);
        expect(JSON.parse(vi.mocked(github.dispatch).mock.lastCall![2].build_spec!)).toMatchObject({
            attempt: 2,
            targets: [target],
            github: false,
        });
        expect(await getDb().select().from(releases)).toHaveLength(1);
    });

    it("keeps a cancelled upload charged until storage recovers and the worker removes it", async () => {
        expect((await post(`/${channelId}`, settings(), "PUT")).status).toBe(200);
        const approval = await proposal("1.2.3");
        expect((await publishApproval(approval)).status).toBe(200);
        await automationTick();
        const { metadata, put, key, file } = await buildUpload(approval);
        const { id } = JSON.parse(approval) as { id: string };
        limitStorage(file.length);
        const upload = storage.putObject;
        vi.spyOn(storage, "putObject").mockImplementationOnce(async (input) => {
            await upload(input);
            const concurrent = await buildUpload(approval, false, "competing.exe");
            expect((await concurrent.put(concurrent.metadata)).status).toBe(413);
            expect(await storage.headObject({ key: concurrent.key })).toBeNull();
            expect((await post(`/${channelId}/plans/${id}/cancel`, {})).status).toBe(200);
        });
        const remove = vi
            .spyOn(storage, "deleteObject")
            .mockRejectedValueOnce(new Error("offline"));
        expect((await put(metadata)).status).toBe(409);
        expect(remove).toHaveBeenCalledTimes(1);
        expect(await storage.headObject({ key })).not.toBeNull();
        await expect(checkStorageQuota(getDb(), projectId, 1)).rejects.toMatchObject({
            status: 413,
        });
        await getDb()
            .update(automationPendingObjects)
            .set({ checkAt: new Date(0) });
        await cleanupNightlies();
        expect(await storage.headObject({ key })).toBeNull();
        await expect(checkStorageQuota(getDb(), projectId, file.length)).resolves.toBeUndefined();
    });

    it.each(["cancel", "disable"])(
        "reuses the version and storage of an unsigned build after %s",
        async (action) => {
            await post(`/${channelId}`, settings(), "PUT");
            const publish = async () => {
                const approval = await proposal("1.2.3");
                expect((await publishApproval(approval)).status).toBe(200);
                const { id, versionCode } = JSON.parse(approval) as {
                    id: string;
                    versionCode: number;
                };
                return { id, versionCode, upload: await buildUpload(approval) };
            };
            const first = await publish();
            await automationTick();
            limitStorage(first.upload.file.length);
            expect((await first.upload.put(first.upload.metadata)).status).toBe(200);
            if (action === "cancel") {
                expect((await post(`/${channelId}/plans/${first.id}/cancel`, {})).status).toBe(200);
            } else {
                expect(await channelSettings(projectId, channelId)).toMatchObject([
                    { busy: true, disableBlocked: false },
                ]);
                expect(
                    (await post(`/${channelId}`, { ...settings(), enabled: false }, "PUT")).status,
                ).toBe(200);
                expect((await post(`/${channelId}`, settings(), "PUT")).status).toBe(200);
            }
            expect(await storage.headObject({ key: first.upload.key })).toBeNull();
            const second = await publish();
            expect(second.versionCode).toBeGreaterThan(first.versionCode);
            expect((await post(`/${channelId}/plans/${first.id}/retry`, {})).status).toBe(409);
            expect(await releasePlans(projectId)).toMatchObject([
                { id: second.id, state: "queued" },
                { id: first.id, state: "cancelled", fileCount: 0 },
            ]);
            await automationTick();
            expect((await second.upload.put(second.upload.metadata)).status).toBe(200);
        },
    );

    it("applies the reimported version floor to new proposals and pending approvals", async () => {
        const { reload } = mockRepository("stable");
        expect((await reload()).status).toBe(200);
        expect(
            (await post(`/${channelId}`, { ...settings(), versionRule: "semver" }, "PUT")).status,
        ).toBe(200);
        const previous = await proposal("2.16.0");
        expect(JSON.parse(previous).versionCode).toBe(525);
        vi.mocked(github.getSourceVersion).mockResolvedValue({ base: "2.15.3", code: 529 });
        expect((await reload()).status).toBe(200);
        expect((await publishApproval(previous)).status).toBe(409);
        const fresh = await proposal("2.16.0");
        expect(JSON.parse(fresh).versionCode).toBe(530);
        expect((await publishApproval(fresh)).status).toBe(200);
    });

    it("rejects an outdated nightly version source on import and when enabling a channel", async () => {
        const { build, reload } = mockRepository("nightly");
        const config = { ...settings(), schedule: { ...schedule, suffix: "nightly" } };
        const save = (enabled: boolean) => post(`/${channelId}`, { ...config, enabled }, "PUT");
        expect((await reload()).status).toBe(200);
        expect((await save(true)).status).toBe(200);
        build.codePointer = "/version/newCode";
        expect((await reload()).status).toBe(409);
        expect((await save(false)).status).toBe(200);
        expect((await reload()).status).toBe(200);
        expect((await save(true)).status).toBe(409);
        config.schedule.codePointer = build.codePointer;
        expect((await save(true)).status).toBe(200);
    });

    it("keeps published history when moving a scheduled channel to a new branch", async () => {
        const config = { ...settings(), schedule, enabled: false };
        expect((await post(`/${channelId}`, config, "PUT")).status).toBe(200);
        const [source] = await getDb().select().from(buildProfiles);
        await getDb()
            .update(buildProfiles)
            .set({ profile: { ...source!.profile, ref: "next" } });
        await getDb()
            .update(automationChannels)
            .set({ lastCommit: "a".repeat(40) });
        const save = async (policyVersion: number) =>
            post(`/${channelId}`, { ...config, enabled: true, ref: "next", policyVersion }, "PUT");
        const compare = vi.spyOn(github, "isAhead").mockResolvedValue(false);
        expect(await (await save(2)).json()).toMatchObject({ code: "BUILD_HISTORY_DIVERGED" });
        compare.mockResolvedValue(true);
        expect(await (await save(1)).json()).toMatchObject({ code: "BUILD_POLICY_UPDATE" });
        expect((await save(2)).status).toBe(200);
        const [row] = await getDb().select().from(automationChannels);
        expect(row?.lastCommit).toBe("a".repeat(40));
    });

    it("preserves targets referenced by a disabled channel configuration", async () => {
        expect((await post(`/${channelId}`, { ...settings(), enabled: false }, "PUT")).status).toBe(
            200,
        );
        const path = `/api/v3/organizations/${organizationId}/projects/${projectId}/targets/${targetId}`;
        const response = await admin.request(path, { method: "DELETE", headers: jsonHeaders });
        expect(response.status).toBe(409);
        expect(await response.json()).toMatchObject({ code: "TARGET_IN_USE" });
    });

    it("reserves deletion of configured channels for owners even when automation is disabled", async () => {
        await addChannel({ ...scope, slug: "stable" });
        expect((await post(`/${channelId}`, { ...settings(), enabled: false }, "PUT")).status).toBe(
            200,
        );
        const path = `/api/v3/organizations/${organizationId}/projects/${projectId}/channels/${channelId}`;
        for (const role of ["editor", "maintainer"] as const) {
            await createUser({ id: role, name: role, email: `${role}@example.test` });
            await addMember({ organizationId, userId: role, role });
            const app = createTestAdminApp(makeSession({ userId: role }));
            const response = await app.request(path, { method: "DELETE", headers: jsonHeaders });
            expect(response.status).toBe(403);
            expect(await response.json()).toMatchObject({ code: "INSUFFICIENT_ROLE" });
        }
        expect((await admin.request(path, { method: "DELETE", headers: jsonHeaders })).status).toBe(
            204,
        );
    });

    it("keeps a channel with a release plan even when the owner requests deletion", async () => {
        await addChannel({ ...scope, slug: "stable" });
        expect((await post(`/${channelId}`, { ...settings(), schedule }, "PUT")).status).toBe(200);
        await getDb()
            .update(automationChannels)
            .set({ nextCheck: new Date(0) })
            .where(eq(automationChannels.channelId, channelId));
        await automationTick();
        const response = await admin.request(
            `/api/v3/organizations/${organizationId}/projects/${projectId}/channels/${channelId}`,
            { method: "DELETE", headers: jsonHeaders },
        );
        expect(response.status).toBe(409);
        expect(await response.json()).toMatchObject({ code: "CHANNEL_DEPLOYED" });
    });

    it.each([false, true])(
        "binds receipts and dual signatures before activation (GitHub distribution %s)",
        async (distribute) => {
            const setup = await post(
                `/${channelId}`,
                {
                    ...settings(),
                    github: distribute
                        ? { prerelease: false, followUps: [{ workflow: "notify.yml", inputs: {} }] }
                        : null,
                },
                "PUT",
            );
            expect(setup.status).toBe(200);
            const outsider = createTestAdminApp(makeSession({ userId: "outsider" }));
            expect((await outsider.request(base)).ok).toBe(false);
            const second = await addChannel({ ...scope, slug: "second" });
            expect((await post(`/${second.id}`, settings(), "PUT")).status).toBe(409);
            const response = await post(`/${channelId}/propose`, {
                version: "1.2.3",
                changes: "Test",
                translations: { "pt-BR": "Test", "fr-CA": "Texte" },
            });
            const { approval } = (await response.json()) as { approval: string };
            const id = JSON.parse(approval).id as string;
            const approvalSig = sign("sha256", Buffer.from(approval), {
                key: operator.privateKey,
                dsaEncoding: "ieee-p1363",
            }).toString("base64");
            const publish = (data: string) =>
                post(`/${channelId}/publish`, { approval: data, approvalSig, approvalKey });
            expect((await publish(approval.replace("1.2.3", "1.2.4"))).status).toBe(403);
            expect((await publish(approval)).status).toBe(200);
            expect((await publish(approval)).status).toBe(200);
            const notes = await getDb()
                .select()
                .from(releaseNotes)
                .where(eq(releaseNotes.releaseId, id));
            expect(notes).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({ locale: "pt-BR", notesMarkdown: "Test" }),
                    expect.objectContaining({ locale: "fr-CA", notesMarkdown: "Texte" }),
                ]),
            );
            await automationTick();
            expect(github.dispatch).toHaveBeenCalledTimes(1);
            const { metadata, put, file } = await buildUpload(approval, distribute);
            await getDb()
                .update(automationPlans)
                .set({ state: "dispatching", runId: null })
                .where(eq(automationPlans.id, id));
            expect((await put(metadata.replace("app.exe", "other.exe"))).status).toBe(401);
            const packagePath = `/api/v3/automation/signing/${channelId}/package/${id}`;
            expect((await machine.request(packagePath, { headers: auth(0) })).status).toBe(204);
            const recovering = await put(metadata);
            expect(recovering.status).toBe(503);
            expect(await recovering.json()).toMatchObject({ code: "RUN_RECOVERY_PENDING" });
            await getDb()
                .update(automationPlans)
                .set({ state: "building", runId: 99 })
                .where(eq(automationPlans.id, id));
            expect((await machine.request(packagePath, { headers: auth(0) })).status).toBe(200);
            expect((await put("{")).status).toBe(400);
            expect((await put(metadata, Buffer.alloc(file.length))).status).toBe(409);
            const limits = limitStorage(file.length - 1);
            expect((await put(metadata)).status).toBe(413);
            limits.mockRestore();
            expect((await put(metadata)).status).toBe(200);
            expect((await put(metadata)).status).toBe(200);
            const quota = limitStorage(file.length + 1);
            await expect(checkStorageQuota(getDb(), projectId, 1)).resolves.toBeUndefined();
            await expect(checkStorageQuota(getDb(), projectId, 2)).rejects.toMatchObject({
                code: "PROJECT_STORAGE_QUOTA_EXCEEDED",
            });
            quota.mockRestore();
            await getDb()
                .update(automationPlans)
                .set({ nextTick: new Date(0) })
                .where(eq(automationPlans.id, id));
            await automationTick();
            const endpoint = `/api/v3/automation/signing/${channelId}`;
            const task = await machine.request(`${endpoint}/next`, { headers: auth(0) });
            expect(task.status).toBe(200);
            const { head, index } = (await task.json()) as { head: string; index: string };
            let bytes = Buffer.from(head, "base64url");
            const signBytes = (bytes: Buffer) => {
                const pae = Buffer.concat([
                    Buffer.from(`DSSEv1 ${headType.length} ${headType} ${bytes.length} `),
                    bytes,
                ]);
                return [
                    sign(null, pae, ml.privateKey),
                    sign("sha512", pae, {
                        key: rsa.privateKey,
                        padding: constants.RSA_PKCS1_PSS_PADDING,
                        saltLength: 64,
                    }),
                ];
            };
            let signatures = signBytes(bytes);
            const submit = (i: number, token = i) =>
                machine.request(`${endpoint}/${id}`, {
                    method: "POST",
                    headers: { ...auth(token), "content-type": "application/json" },
                    body: JSON.stringify({
                        keyid: keys[i]!.keyid,
                        sig: signatures[i]!.toString("base64"),
                    }),
                });
            expect((await submit(0, 1)).status).toBe(403);
            expect((await submit(0)).status).toBe(200);
            expect((await publicApi.request(channelPath)).status).toBe(404);
            expect((await submit(1)).status).toBe(200);
            expect((await submit(1)).status).toBe(200);
            if (distribute) {
                expect(JSON.parse(bytes.toString())).toMatchObject({ operation: "prepare" });
                await expectProtected(id, "prepare");
                const tick = async () => {
                    await getDb()
                        .update(automationPlans)
                        .set({ nextTick: new Date(0) })
                        .where(eq(automationPlans.id, id));
                    await automationTick();
                };
                const deliver = vi
                    .spyOn(github, "publishRelease")
                    .mockImplementation(async (_, __, external, ___, save, staging) => {
                        if (staging) {
                            await save(17);
                        } else if (external !== 17) {
                            throw new Error("expected staged release");
                        }
                    });
                await tick();
                expect(deliver.mock.calls[0]?.[5]).toBe(true);
                deliver.mockRejectedValueOnce(
                    ApiError.conflict("DISTRIBUTION_FAILED", "release failed"),
                );
                await tick();
                expect(await releasePlans(projectId)).toMatchObject([
                    { state: "failed", retryable: true },
                ]);
                expect((await publicApi.request(channelPath)).status).toBe(404);
                expect((await post(`/${channelId}/plans/${id}/retry`, {})).status).toBe(200);
                await tick();
                await tick();
                expect((await publicApi.request(channelPath)).status).toBe(404);
                const request = await machine.request(`${endpoint}/next`, { headers: auth(0) });
                const final = (await request.json()) as {
                    head: string;
                    index: string;
                    preparation: { payload: string };
                    evidence: unknown[];
                };
                expect(final.preparation.payload).toBe(bytes.toString("base64"));
                await expectProtected(id, "publish");
                expect(final.evidence).toEqual([]);
                expect(final.index).toBe(index);
                expect((await submit(0)).status).toBe(400);
                bytes = Buffer.from(final.head, "base64url");
                expect(JSON.parse(bytes.toString())).toMatchObject({
                    operation: "publish",
                    sequence: 2,
                });
                signatures = signBytes(bytes);
                expect((await submit(0)).status).toBe(200);
                expect((await publicApi.request(channelPath)).status).toBe(404);
                const worker = await import("@/modules/automation/distribution-worker");
                vi.spyOn(worker, "activateDistribution").mockImplementationOnce(async (tx) => {
                    await tx
                        .update(automationChannels)
                        .set({ paused: true })
                        .where(eq(automationChannels.channelId, channelId));
                    throw new Error("stale publication");
                });
                expect((await submit(1)).status).toBe(200);
                expect((await publicApi.request(channelPath)).status).toBe(404);
                expect(await releasePlans(projectId, { id })).toMatchObject([
                    {
                        state: "failed",
                        paused: false,
                        signatureCount: 2,
                        error: "ACTIVATION_FAILED",
                        retryable: true,
                    },
                ]);
                const priorId = randomUUID();
                const oldDate = new Date(Date.now() - 86400000);
                await getDb()
                    .insert(releases)
                    .values({ ...scope, id: priorId, version: "1.2.2", versionCode: 524 });
                await getDb()
                    .insert(automationPlans)
                    .values({
                        id: priorId,
                        channelId,
                        revision: 1,
                        state: "published",
                        publishedAt: oldDate,
                        createdAt: oldDate,
                        head: bytes.toString(),
                        approval: JSON.stringify({
                            ...JSON.parse(approval),
                            id: priorId,
                            version: "1.2.2",
                            versionCode: 524,
                        }),
                        indexBytes: Buffer.from(index, "base64url").toString(),
                        indexSha: sha256(Buffer.from(index, "base64url")),
                    });
                await getDb()
                    .update(automationChannels)
                    .set({ currentId: priorId, renewAt: new Date(0) })
                    .where(eq(automationChannels.channelId, channelId));
                await automationTick();
                expect(await releasePlans(projectId, { id: priorId })).toMatchObject([
                    { state: "published" },
                ]);
                expect((await post(`/${channelId}/plans/${id}/retry`, {})).status).toBe(200);
                const followTick = async () => {
                    await getDb()
                        .update(automationPlans)
                        .set({ followUpAt: new Date(0) })
                        .where(eq(automationPlans.id, id));
                    await automationTick();
                };
                vi.mocked(github.dispatch).mockRejectedValueOnce(
                    new Error("dispatch response lost"),
                );
                const lookup = vi.spyOn(github, "recoverFollowUp").mockResolvedValueOnce(8443);
                await followTick();
                expect((await publicApi.request(channelPath)).status).toBe(200);
                const requestId = vi.mocked(github.dispatch).mock.lastCall![2].apiv3_request;
                expect(requestId).toBeTruthy();
                await followTick();
                expect(lookup).toHaveBeenCalledWith(expect.anything(), "notify.yml", requestId);
                vi.mocked(github.runComplete).mockRejectedValueOnce(
                    ApiError.conflict("BUILD_FAILED", "failed"),
                );
                await followTick();
                expect(github.runComplete).toHaveBeenCalledWith(
                    expect.anything(),
                    8443,
                    "notify.yml",
                );
                expect(deliver.mock.calls.map((call) => call[2])).toEqual([null, 17, 17]);
                expect(github.dispatch).toHaveBeenCalledTimes(2);
                expect(await releasePlans(projectId, { id })).toMatchObject([
                    {
                        state: "published",
                        followUps: [{ state: "failed", runId: 8443 }],
                    },
                ]);
                expect((await publicApi.request(channelPath)).status).toBe(200);
                expect((await post(`/${channelId}/plans/${id}/retry-follow-ups`, {})).status).toBe(
                    200,
                );
                await followTick();
                await followTick();
                expect(await releasePlans(projectId, { id })).toMatchObject([
                    {
                        state: "published",
                        followUps: [{ state: "completed", runId: 99 }],
                    },
                ]);
                expect(await publicationHistory(projectId, id)).toEqual(
                    expect.arrayContaining([
                        expect.objectContaining({
                            state: "failed",
                            operation: "prepare",
                            error: "release failed",
                        }),
                        expect.objectContaining({ state: "published", operation: "publish" }),
                    ]),
                );
            }
            expect(await currentUpdates(projectId)).toMatchObject([
                { channelId, releaseId: id, version: "1.2.3" },
            ]);
            expect(await releasePlans(projectId, { id })).toMatchObject([
                { current: true, signatureCount: 2, id },
            ]);
            const translated = await publicApi.request(
                `/v3/sample/app/releases/${id}/notes?locale=fr-CA`,
            );
            expect(await translated.json()).toMatchObject({
                locale: "fr-CA",
                notesMarkdown: "Texte",
                githubPublished: distribute,
            });
            const published = await publicApi.request(channelPath);
            expect(await published.json()).toMatchObject({
                payload: bytes.toString("base64"),
                payloadType: headType,
            });
            const etag = published.headers.get("etag")!;
            await getDb()
                .update(automationChannels)
                .set({ delegationSha: "a".repeat(64) })
                .where(eq(automationChannels.channelId, channelId));
            const refreshed = await publicApi.request(channelPath, {
                headers: { "if-none-match": etag },
            });
            expect(refreshed.status).toBe(200);
            expect(refreshed.headers.get("etag")).not.toBe(etag);
            const cached = await publicApi.request(channelPath, {
                headers: { "if-none-match": refreshed.headers.get("etag")! },
            });
            expect(cached.status).toBe(304);
            expect(cached.headers.get("x-apiv3-delegation")).toBe("a".repeat(64));
            await getDb()
                .update(automationChannels)
                .set({ delegationSha: null })
                .where(eq(automationChannels.channelId, channelId));
            const hash = sha256(Buffer.from(index, "base64url"));
            const read = await publicApi.request(`/v3/sample/app/indexes/${hash}.json`);
            expect(sha256(await read.text())).toBe(hash);
            const [current] = await getDb()
                .select()
                .from(automationChannels)
                .where(eq(automationChannels.channelId, channelId));
            const expiredPayload = Buffer.from(
                JSON.stringify({
                    ...JSON.parse(bytes.toString()),
                    expiresAt: new Date(0),
                }),
            ).toString("base64");
            await getDb()
                .update(automationChannels)
                .set({
                    renewAt: new Date(0),
                    signedHead: { ...current!.signedHead!, payload: expiredPayload },
                })
                .where(eq(automationChannels.channelId, channelId));
            expect((await publicApi.request(channelPath)).status).toBe(503);
            await automationTick();
            expect(await channelSettings(projectId, channelId)).toMatchObject([
                { busy: false, lastError: "HEAD_EXPIRED" },
            ]);
            await getDb()
                .update(automationChannels)
                .set({
                    signedHead: current!.signedHead,
                    renewAt: new Date(0),
                    nextCheck: new Date(0),
                    settings: { ...current!.settings, github: null, schedule, policyVersion: 2 },
                })
                .where(eq(automationChannels.channelId, channelId));
            const headLookup = vi.mocked(github.getHead);
            headLookup.mockClear().mockRejectedValue(new Error("GitHub unavailable"));
            await automationTick();
            expect(headLookup).not.toHaveBeenCalled();
            headLookup.mockResolvedValue(commit);
            expect(await currentUpdates(projectId)).toMatchObject([{ channelId, releaseId: id }]);
            expect((await machine.request(`${endpoint}/next`, { headers: auth(0) })).status).toBe(
                204,
            );
            const renewal = await machine.request(`${endpoint}/next`, {
                headers: { ...auth(0), "x-signing-epoch": "1", "x-signing-policy": "1" },
            });
            const next = (await renewal.json()) as {
                head: string;
                index: string;
                evidence: unknown[];
                currentHead: unknown;
            };
            expect(next.currentHead).toEqual(current!.signedHead);
            expect(next.index).toBe(index);
            expect(next.evidence).toEqual([]);
            expect(JSON.parse(Buffer.from(next.head, "base64url").toString())).toMatchObject({
                operation: "renew",
                sequence: distribute ? 3 : 2,
            });
            await expectProtected(id, "renew");
            expect((await submit(0)).status).toBe(400);
            expect((await publicApi.request(channelPath)).status).toBe(200);
            const [live] = await getDb()
                .select()
                .from(automationChannels)
                .where(eq(automationChannels.channelId, channelId));
            const nightly = {
                ...live!,
                channelId: second.id,
                lastCommit: null,
                settings: {
                    ...live!.settings,
                    github: null,
                    schedule: { ...schedule, suffix: "nightly" },
                },
            };
            const pendingPolicy = vi
                .spyOn(await import("@/modules/automation/delegations"), "currentDelegation")
                .mockResolvedValue({
                    projectId,
                    revision: 2,
                    digest: "b".repeat(64),
                    bundle: "{}",
                    expiresAt: new Date(Date.now() + 86400000),
                });
            await expect(propose(nightly)).rejects.toMatchObject({ code: "BASELINE_ROTATING" });
            await getDb()
                .update(automationChannels)
                .set({ delegationSha: "b".repeat(64) })
                .where(eq(automationChannels.channelId, channelId));
            const preview = JSON.parse((await propose(nightly))!);
            pendingPolicy.mockRestore();
            expect(preview).toMatchObject({
                baselineRelease: id,
                version: `1.2.3-nightly.${commit.slice(0, 12)}`,
                versionCode: JSON.parse(approval).versionCode,
            });
            await getDb()
                .update(automationChannels)
                .set({ paused: true })
                .where(eq(automationChannels.channelId, channelId));
            await expect(propose(nightly)).rejects.toThrow("当前正式版已暂停");
            expect(github.getSourceVersion).not.toHaveBeenCalled();
            const [source] = await getDb().select().from(buildProfiles);
            await getDb()
                .update(buildProfiles)
                .set({ profile: { ...source!.profile, repositoryId: 121 } });
            const migrated = await propose({
                ...nightly,
                settings: { ...nightly.settings, repositoryId: 121 },
            });
            expect(JSON.parse(migrated!)).toMatchObject({
                versionCode: 524,
                version: `2.15.1-nightly.${commit.slice(0, 12)}`,
            });
            await getDb().update(buildProfiles).set({ profile: source!.profile });
            if (!distribute) {
                signatures = signBytes(Buffer.from(next.head, "base64url"));
                expect((await submit(0)).status).toBe(200);
                expect((await submit(1)).status).toBe(200);
                expect((await post(`/${channelId}/plans/${id}/pause`, {})).status).toBe(200);
                await expectProtected(id, "pause");
            }
            const [pending] = await getDb()
                .select()
                .from(automationPlans)
                .where(eq(automationPlans.id, id));
            const expired = new Date(0);
            await getDb()
                .update(automationPlans)
                .set({
                    head: JSON.stringify({ ...JSON.parse(pending!.head!), expiresAt: expired }),
                    nextTick: expired,
                })
                .where(eq(automationPlans.id, id));
            await automationTick();
            expect(await releasePlans(projectId, { id })).toMatchObject([
                { state: "failed", error: "SIGNATURE_TIMEOUT", retryable: false },
            ]);
            const retry = await post(`/${channelId}/plans/${id}/retry`, {});
            expect(retry.status).toBe(409);
            expect(await retry.json()).toMatchObject({ code: "SIGNATURE_EXPIRED" });
        },
    );

    it("confirms only closed, unsigned Nightly attempts after the approval expires", async () => {
        expect((await post(`/${channelId}`, { ...settings(), schedule }, "PUT")).status).toBe(200);
        const db = getDb();
        await db.update(automationChannels).set({ nextCheck: new Date(0) });
        await automationTick();
        const [plan] = await db.select().from(automationPlans);
        const path = `/api/v3/automation/signing/${channelId}/unsigned/${plan!.id}`;
        const check = () => machine.request(path, { headers: auth(0) });
        const head = JSON.stringify({ releaseId: plan!.id, sequence: 1 });
        await db.update(automationPlans).set({ head, state: "failed", scheduledCommit: null });
        expect((await check()).status).toBe(204);
        const expired = JSON.stringify({
            ...JSON.parse(plan!.approval),
            issuedAt: new Date(Date.now() - 10800000).toISOString(),
            expiresAt: new Date(Date.now() - 3600000).toISOString(),
        });
        await db.update(automationPlans).set({ approval: expired, state: "signing" });
        expect((await check()).status).toBe(204);
        await db.update(automationPlans).set({ state: "failed" });
        expect((await machine.request(path)).status).toBe(401);
        expect(await (await check()).json()).toEqual({
            id: plan!.id,
            commit,
            digest: sha256(head),
        });
        await db.update(automationPlans).set({
            state: "cancelled",
            signatures: [{ keyid: keys[0]!.keyid, sig: "AAAA" }],
        });
        expect((await check()).status).toBe(204);
        await db.update(automationPlans).set({ signatures: [], publishedAt: new Date() });
        expect((await check()).status).toBe(204);
    });

    it("never schedules GitHub publication and deduplicates the source commit", async () => {
        const input = { ...settings(), schedule };
        expect(
            (await post(`/${channelId}`, { ...input, github: { prerelease: false } }, "PUT"))
                .status,
        ).toBe(400);
        expect((await post(`/${channelId}`, input, "PUT")).status).toBe(200);
        const due = () =>
            getDb()
                .update(automationChannels)
                .set({ nextCheck: new Date(0) })
                .where(eq(automationChannels.channelId, channelId));
        await due();
        await Promise.all([automationTick(), automationTick()]);
        await getDb().update(automationPlans).set({ state: "published" });
        await getDb().update(automationChannels).set({ lastCommit: commit });
        await due();
        await automationTick();
        expect(github.dispatch).toHaveBeenCalledOnce();
        expect(github.getSourceVersion).toHaveBeenCalledOnce();
    });

    it("keeps the source version code across commits without reserving a manual release number", async () => {
        await getDb()
            .insert(releases)
            .values({ ...scope, version: "2.15.1", versionCode: 524 });
        expect((await post(`/${channelId}`, { ...settings(), schedule }, "PUT")).status).toBe(200);
        const next = `000000000001${"c".repeat(28)}`;
        const samePrefix = next.slice(0, 12) + "e".repeat(28);
        vi.spyOn(github, "isAhead").mockResolvedValue(true);
        for (const head of [commit, next, samePrefix]) {
            vi.mocked(github.getHead).mockResolvedValue(head);
            await getDb()
                .update(automationChannels)
                .set({ nextCheck: new Date(0) });
            await automationTick();
            expect(github.dispatch).toHaveBeenLastCalledWith(
                expect.anything(),
                "release.yml",
                expect.objectContaining({
                    expected_sha: head,
                    version_code: "524",
                    version: `2.15.1-preview.${head.slice(0, 12)}`,
                }),
            );
            await getDb().update(automationPlans).set({ state: "published" });
            await getDb().update(automationChannels).set({ lastCommit: head });
        }
        expect(github.isAhead).toHaveBeenLastCalledWith(expect.anything(), next, samePrefix);
        expect(github.dispatch).toHaveBeenCalledTimes(3);
        vi.mocked(github.getSourceVersion).mockResolvedValue({ base: "2.15.2", code: 525 });
        vi.mocked(github.getHead).mockResolvedValue("b".repeat(40));
        await getDb()
            .update(automationChannels)
            .set({ nextCheck: new Date(0) });
        await automationTick();
        expect(github.dispatch).toHaveBeenCalledTimes(4);
        await getDb().update(automationPlans).set({ state: "published" });
        expect((await post(`/${channelId}`, settings(), "PUT")).status).toBe(409);
        expect(
            (await post(`/${channelId}`, { ...settings(), policyVersion: 2 }, "PUT")).status,
        ).toBe(200);
        const result = await post(`/${channelId}/propose`, { version: "2.15.2", changes: "" });
        const { approval } = (await result.json()) as { approval: string };
        expect(JSON.parse(approval).versionCode).toBe(525);
        await getDb()
            .insert(releases)
            .values({ ...scope, version: "2.15.2", versionCode: 525 });
        const duplicates = await getDb()
            .insert(releases)
            .values({ ...scope, version: "2.15.3", versionCode: 525 })
            .onConflictDoNothing()
            .returning();
        expect(duplicates).toHaveLength(0);
    });

    it("discards the proposal if the version source changes while reading the commit", async () => {
        const input = { ...settings(), schedule };
        expect((await post(`/${channelId}`, input, "PUT")).status).toBe(200);
        await getDb()
            .update(automationChannels)
            .set({ nextCheck: new Date(0) });
        vi.mocked(github.getSourceVersion).mockImplementationOnce(async () => {
            const changed = { ...input, schedule: { ...schedule, versionFile: "other.json" } };
            const [prior] = await getDb().select().from(buildProfiles);
            await getDb()
                .update(buildProfiles)
                .set({ profile: { ...prior!.profile, versionFile: "other.json" } })
                .where(eq(buildProfiles.projectId, projectId));
            const response = await post(`/${channelId}`, changed, "PUT");
            if (!response.ok) {
                throw new Error("configuration change failed");
            }
            return { base: "2.15.1", code: 524 };
        });
        await automationTick();
        const [config] = await getDb().select().from(automationChannels);
        expect(config?.settings.schedule?.versionFile).toBe("other.json");
        expect(await getDb().select().from(automationPlans)).toHaveLength(0);
        expect(github.dispatch).not.toHaveBeenCalled();
    });

    it.each(["building", "signing"])(
        "reschedules the same commit after an unsigned %s failure",
        async (stage) => {
            expect((await post(`/${channelId}`, { ...settings(), schedule }, "PUT")).status).toBe(
                200,
            );
            const due = () =>
                getDb()
                    .update(automationChannels)
                    .set({ nextCheck: new Date(0) });
            await due();
            await automationTick();
            if (stage === "signing") {
                await getDb()
                    .update(automationPlans)
                    .set({ state: "signing", head: JSON.stringify({ operation: "publish" }) });
            } else {
                vi.mocked(github.runComplete).mockRejectedValueOnce(
                    ApiError.conflict("BUILD_FAILED", "failed"),
                );
            }
            await getDb()
                .update(automationPlans)
                .set({ nextTick: new Date(0) });
            await automationTick();
            await due();
            await automationTick();
            const dispatches = vi.mocked(github.dispatch).mock.calls.map((call) => call[2]);
            expect(dispatches).toHaveLength(2);
            expect(dispatches[0]?.expected_sha).toBe(commit);
            expect(dispatches[1]?.expected_sha).toBe(commit);
            expect(dispatches[0]?.plan_id).not.toBe(dispatches[1]?.plan_id);
        },
    );
});
