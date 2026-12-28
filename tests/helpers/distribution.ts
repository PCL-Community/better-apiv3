import { getDb } from "@/infrastructure/db";
import { automationChannels, automationFiles, automationPlans } from "@/infrastructure/db/schema";
import * as storage from "@/infrastructure/storage/s3";
import {
    approvalSchema,
    type AutomationSettings,
    type FileInfo,
    sha256,
} from "@/modules/automation/protocol";
import { repositoryTrust } from "@/modules/repositories/client-trust";
import { vi } from "vitest";

export function memoryStorage() {
    const objects = new Map<string, Uint8Array>();
    const read = (key: string) => {
        const bytes = objects.get(key);
        if (!bytes) {
            throw new Error("Object does not exist");
        }
        return bytes;
    };
    vi.spyOn(storage, "isStorageConfigured").mockReturnValue(true);
    vi.spyOn(storage, "getStorageBucket").mockReturnValue("distribution-test");
    vi.spyOn(storage, "putObject").mockImplementation(async ({ key, body }) => {
        if (!(body instanceof Uint8Array)) {
            throw new Error("Expected bytes");
        }
        objects.set(key, body);
    });
    vi.spyOn(storage, "readObjectBytes").mockImplementation(async ({ key }) => read(key));
    vi.spyOn(storage, "readObjectStream").mockImplementation(
        async ({ key }) => new Response(new Uint8Array(read(key))).body!,
    );
    vi.spyOn(storage, "deleteObject").mockImplementation(async ({ key }) => {
        objects.delete(key);
    });
    return objects;
}

export async function seedDistribution(input: {
    organizationId: string;
    projectId: string;
    channelId: string;
    releaseId: string;
    targetId?: string;
    objectKey: string;
    file: FileInfo;
}) {
    const db = getDb();
    const { file, releaseId, channelId } = input;
    const configured = file.repository
        ? { repositories: [file.repository] }
        : file.sparkle
          ? { sparkle: true }
          : { mirrors: true };
    const settings = {
        enabled: true,
        repositoryId: 42,
        repository: "demo/repo",
        ref: "main",
        workflow: "release.yml",
        reusableWorkflows: [],
        epoch: 1,
        policyVersion: 1,
        keys: [],
        signerTokenHashes: [],
        approvalKeys: [],
        targetIds: [],
        lifetimeHours: 48,
        renewHours: 12,
        schedule: null,
        github: null,
        ...configured,
    } satisfies AutomationSettings;
    const target = file.target
        ? {
              platform: file.target.platform,
              arch: file.target.arch,
              packageFormat: file.target.packageFormat,
          }
        : { platform: "linux", arch: "x64", packageFormat: "tar-gz" };
    const approval = approvalSchema.parse({
        id: releaseId,
        orgId: input.organizationId,
        projectId: input.projectId,
        project: "repo-app",
        channelId,
        channel: "stable",
        repositoryId: 42,
        repository: "demo/repo",
        ref: "main",
        workflow: "release.yml",
        commit: "d".repeat(40),
        version: file.sparkle ? "2.0.0" : "1.2.3",
        versionCode: file.sparkle ? 200 : 123,
        changes: "Fixes",
        policyVersion: 1,
        epoch: 1,
        mode: "manual",
        publishGithub: false,
        ...configured,
        targets: [target],
        issuedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 7200000).toISOString(),
    });
    await db.insert(automationChannels).values({ channelId, settings });
    const indexBytes = file.repository
        ? JSON.stringify({
              targets: [
                  {
                      repositoryPackages: [
                          {
                              repository: file.repository,
                              ...(await repositoryTrust(
                                  "repo-org",
                                  approval.project,
                                  input.projectId,
                                  file.repository,
                              )),
                          },
                      ],
                  },
              ],
          })
        : null;
    const [plan] = await db
        .insert(automationPlans)
        .values({
            id: releaseId,
            channelId,
            revision: 1,
            indexBytes,
            indexSha: indexBytes ? sha256(indexBytes) : null,
            state: "releasing",
            approval: JSON.stringify(approval),
            signatures: ["a", "b"].map((keyid) => ({ keyid: keyid.repeat(64), sig: "AAAA" })),
        })
        .returning();
    await db.insert(automationFiles).values({
        planId: releaseId,
        name: file.name,
        objectKey: input.objectKey,
        token: "fixture",
        size: file.bytes,
        metadata: JSON.stringify(file),
        targetId: input.targetId ?? null,
    });
    return { settings, plan: plan! };
}
