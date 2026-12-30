import { githubClient } from "@/infrastructure/auth/github";
import { getDb } from "@/infrastructure/db";
import {
    accessRules,
    auditLogs,
    organizationRoleGrants,
    session,
} from "@/infrastructure/db/schema";
import { requireLockedOrganizationRole, requireOrganizationRole } from "@/modules/access/service";
import { notifySessionEnded } from "@/modules/access/notifications";
import { listOrganizationAuditLogs } from "@/modules/audit/service";
import { createJob } from "@/modules/jobs/service";
import { deleteAccessRule, updateMember } from "@/modules/organizations/service";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestAdminApp, makeSession } from "../helpers/app";
import {
    addGithubAccount,
    addMember,
    createOrganization,
    createProject,
    createUser,
    truncateAll,
} from "../helpers/db";

vi.mock("@/infrastructure/auth/auth", () => ({
    getAuth: () => ({ api: { getAccessToken: async () => ({ accessToken: "fixture" }) } }),
}));

const org = crypto.randomUUID();
const other = crypto.randomUUID();
const ruleId = crypto.randomUUID();
const id = "publisher";
const viewer = makeSession({ userId: id });

async function addTeamGrant() {
    await addGithubAccount({ id: "account", userId: id, githubId: "123" });
    await getDb().insert(accessRules).values({
        id: ruleId,
        organizationId: org,
        kind: "github_team",
        githubOrgSlug: "sample",
        githubTeamSlug: "publish",
        role: "maintainer",
    });
    await getDb()
        .insert(organizationRoleGrants)
        .values({
            organizationId: org,
            ruleId,
            userId: id,
            role: "maintainer",
            verifiedAt: new Date(Date.now() - 10 * 60_000),
        });
    vi.spyOn(githubClient, "getUser").mockResolvedValue({
        id: "123",
        login: "abc",
        name: null,
        email: null,
        avatarUrl: null,
    });
}

describe("organization authorization", () => {
    beforeEach(async () => {
        await truncateAll();
        await createOrganization({ id: org, slug: "first", name: "First" });
        await createOrganization({ id: other, slug: "other", name: "Other" });
        for (const userId of ["owner", id]) {
            await createUser({ id: userId, name: userId, email: userId + "@example.test" });
        }
        await addMember({ organizationId: org, userId: "owner", role: "owner" });
        await addMember({ organizationId: org, userId: id, role: "viewer" });
        await addMember({ organizationId: other, userId: id, role: "owner" });
        await getDb().insert(session).values(viewer.session);
    });
    afterEach(() => vi.restoreAllMocks());

    it("uses explicit access while team verification is unavailable and rechecks a confirmed departure", async () => {
        await addTeamGrant();
        const verify = vi
            .spyOn(githubClient, "getTeamMembership")
            .mockRejectedValueOnce(new Error("temporary failure"))
            .mockResolvedValue(null);
        await expect(requireOrganizationRole(id, org, "viewer")).resolves.toMatchObject({
            role: "viewer",
        });
        expect(verify).not.toHaveBeenCalled();
        await expect(requireOrganizationRole(id, org, "maintainer")).rejects.toMatchObject({
            status: 503,
        });
        expect(await getDb().select().from(organizationRoleGrants)).toHaveLength(1);
        await expect(requireOrganizationRole(id, org, "maintainer")).rejects.toMatchObject({
            status: 403,
        });
        expect(await getDb().select().from(organizationRoleGrants)).toHaveLength(0);
        await expect(requireOrganizationRole(id, other, "owner")).resolves.toMatchObject({
            role: "owner",
        });
    });

    it("discards a team verification that finished after deletion of the rule", async () => {
        await addTeamGrant();
        const started = Promise.withResolvers<void>();
        const result = Promise.withResolvers<"active">();
        const verify = vi.spyOn(githubClient, "getTeamMembership").mockImplementation(async () => {
            started.resolve();
            return result.promise;
        });
        const request = requireOrganizationRole(id, org, "maintainer");
        await started.promise;
        await deleteAccessRule("owner", org, ruleId, null);
        result.resolve("active");
        await expect(request).rejects.toMatchObject({ status: 403 });
        expect(verify).toHaveBeenCalledTimes(1);
        expect(await getDb().select().from(organizationRoleGrants)).toHaveLength(0);
    });

    it("rejects an earlier decision at commit and preserves the other organization", async () => {
        await updateMember("owner", org, id, { role: "maintainer" }, null);
        const approval = await requireOrganizationRole(id, org, "maintainer");
        await updateMember("owner", org, id, { disabled: true }, null);
        await expect(
            getDb().transaction((tx) => requireLockedOrganizationRole(tx, id, org, "maintainer")),
        ).rejects.toMatchObject({ status: 404 });
        expect(await getDb().select().from(session)).toHaveLength(1);
        await updateMember("owner", org, id, { disabled: false }, null);
        const restored = await requireOrganizationRole(id, org, "maintainer");
        expect(restored.publishRevokedAtVersion).toBeGreaterThan(approval.accessVersion);
        expect(restored.policyVersion).toBeGreaterThan(approval.policyVersion);
    });

    it("removes sessions only for people losing their last organization when a shared rule is deleted", async () => {
        await addTeamGrant();
        const teammate = makeSession({ userId: "teammate" });
        await createUser({ id: "teammate", name: "Member", email: "member@example.test" });
        await getDb().insert(session).values(teammate.session);
        await getDb().insert(organizationRoleGrants).values({
            organizationId: org,
            userId: "teammate",
            ruleId,
            role: "maintainer",
        });
        await deleteAccessRule("owner", org, ruleId, null);
        expect(await getDb().select({ userId: session.userId }).from(session)).toEqual([
            { userId: id },
        ]);
        await expect(requireOrganizationRole(id, org, "viewer")).resolves.toMatchObject({
            role: "viewer",
        });
        await expect(requireOrganizationRole("teammate", org, "viewer")).rejects.toMatchObject({
            status: 404,
        });
    });

    it("filters restricted audit events before pagination and omits private details", async () => {
        await getDb()
            .insert(auditLogs)
            .values([
                {
                    organizationId: org,
                    actorUserId: "owner",
                    action: "announcement.published",
                    metadata: { body: "private" },
                    requestId: "trace",
                },
                {
                    organizationId: org,
                    actorUserId: "owner",
                    action: "organization.member_updated",
                    metadata: { role: "owner" },
                },
            ]);
        const page = await listOrganizationAuditLogs(id, org, { limit: 1 });
        expect(page).toMatchObject({
            items: [
                {
                    action: "announcement.published",
                    actorEmail: null,
                    metadata: {},
                    requestId: null,
                },
            ],
            nextCursor: null,
        });
        expect((await listOrganizationAuditLogs("owner", org, { limit: 50 })).items).toHaveLength(
            2,
        );
    });

    it.each(["membership", "session"])(
        "closes the job stream after %s revocation",
        async (reason) => {
            const project = await createProject({ organizationId: org, slug: "project" });
            const job = await createJob(getDb(), {
                organizationId: org,
                projectId: project.id,
                kind: "mirror_object",
                payload: { objectKey: "sample", mirrorId: crypto.randomUUID() },
            });
            const response = await createTestAdminApp(viewer).request(
                `/api/v3/organizations/${org}/projects/${project.id}/jobs/${job.id}/events`,
            );
            expect(response.status).toBe(200);
            const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
            try {
                expect((await reader.read()).value).toContain("event: snapshot");
                if (reason === "membership") {
                    await updateMember("owner", org, id, { disabled: true }, null);
                } else {
                    await getDb().delete(session).where(eq(session.id, viewer.session.id));
                    notifySessionEnded(id);
                }
                expect((await reader.read()).value).toContain("event: revoked");
                expect((await reader.read()).done).toBe(true);
            } finally {
                await reader.cancel();
            }
        },
    );
});
