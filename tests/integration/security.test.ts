import { getDb } from "@/infrastructure/db";
import { auditLogs, organizationMembers, passkeys, session } from "@/infrastructure/db/schema";
import { updateMember } from "@/modules/organizations/service";
import { confirmedPolicy } from "@/modules/security/policy";
import { issueEnrollment, securitySummary } from "@/modules/security/service";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";

import { createTestAdminApp, jsonHeaders, makeSession } from "../helpers/app";
import {
    addGithubAccount,
    addMember,
    createOrganization,
    createUser,
    truncateAll,
} from "../helpers/db";

const auth = makeSession({ userId: "owner" });
const orgId = "33333333-1111-4111-8111-111111111111";
const app = createTestAdminApp(auth);

describe("personal security controls", () => {
    beforeEach(async () => {
        await truncateAll();
        await createUser({ id: auth.user.id, name: "Owner", email: "owner@account.test" });
        await createUser({ id: "viewer", name: "Viewer", email: "viewer@account.test" });
        await createOrganization({ id: orgId, slug: "security", name: "Security" });
        await addMember({ organizationId: orgId, userId: "owner", role: "owner" });
        await addMember({ organizationId: orgId, userId: "viewer", role: "viewer" });
        await addGithubAccount({ id: "account", userId: "owner", githubId: "1001" });
        await getDb()
            .insert(session)
            .values([
                auth.session,
                { ...auth.session, id: "other-browser", token: "another-token" },
                makeSession({ userId: "viewer" }).session,
            ]);
    });

    it("lists opaque device references and signs out only the selected user's other sessions", async () => {
        const { sessions } = await securitySummary(auth);
        expect(sessions).toHaveLength(2);
        expect(sessions.filter((s) => s.current)).toHaveLength(1);
        expect(JSON.stringify(sessions)).not.toContain("token");
        expect(JSON.stringify(sessions)).not.toContain(auth.session.id);
        const other = sessions.find((s) => !s.current)!;
        const result = await app.request(`/api/v3/security/sessions/${other.id}`, {
            method: "DELETE",
            headers: jsonHeaders,
        });
        expect(result.status).toBe(204);
        const rows = await getDb().select({ id: session.id }).from(session);
        expect(rows.map((row) => row.id).sort()).toEqual(["session_owner", "session_viewer"]);
    });

    it("requires the local setup code and records recovery without retaining sessions or keys", async () => {
        const code = await issueEnrollment("1001", false);
        const options = await app.request("/api/v3/security/passkeys/options", {
            method: "POST",
            headers: jsonHeaders,
            body: JSON.stringify({ label: "Laptop", code }),
        });
        expect(options.status).toBe(200);
        expect(await options.json()).toMatchObject({
            authenticatorSelection: { userVerification: "required" },
        });
        await getDb().insert(passkeys).values({
            userId: "owner",
            label: "Laptop",
            credentialId: "fixture",
            publicKey: "fixture",
            counter: 0,
        });
        await expect(issueEnrollment("1001", false)).rejects.toThrow("already registered");
        await issueEnrollment("1001", true);
        expect(await getDb().select().from(passkeys)).toHaveLength(0);
        expect(
            await getDb().select().from(session).where(eq(session.userId, "owner")),
        ).toHaveLength(0);
        expect(
            await getDb().select().from(session).where(eq(session.userId, "viewer")),
        ).toHaveLength(1);
        const audit = await getDb().select().from(auditLogs);
        expect(audit.map((row) => row.action)).toContain("security.recovery_started");
        expect(JSON.stringify(audit)).not.toContain(code);
    });

    it("pauses changes to membership until enrollment or confirmation completes", async () => {
        const change = () =>
            app.request(`/api/v3/organizations/${orgId}/members/viewer`, {
                method: "PATCH",
                headers: jsonHeaders,
                body: JSON.stringify({ role: "maintainer" }),
            });
        await issueEnrollment("1001", false);
        expect(await (await change()).json()).toMatchObject({
            status: 428,
            code: "PASSKEY_REQUIRED",
        });
        await getDb().insert(passkeys).values({
            userId: "owner",
            label: "Laptop",
            credentialId: "fixture",
            publicKey: "fixture",
            counter: 0,
        });
        const prompt = await change();
        expect(prompt.status).toBe(428);
        expect(await prompt.json()).toMatchObject({
            code: "CONFIRM_ACTION",
            action: "members",
            labels: ["Security"],
            changes: expect.arrayContaining([
                { field: "role", before: "viewer", after: "maintainer" },
            ]),
            options: { userVerification: "required" },
        });
        const [member] = await getDb()
            .select()
            .from(organizationMembers)
            .where(eq(organizationMembers.userId, "viewer"));
        expect(member?.role).toBe("viewer");
    });

    it("rechecks a pending role change if enrollment starts before the write commits", async () => {
        await confirmedPolicy.run({ userId: auth.user.id, staged: true }, async () => {
            await issueEnrollment("1001", false);
            await expect(
                updateMember(auth.user.id, orgId, "viewer", { role: "editor" }, null),
            ).rejects.toMatchObject({ code: "POLICY_CHANGED" });
        });
        const [member] = await getDb()
            .select()
            .from(organizationMembers)
            .where(eq(organizationMembers.userId, "viewer"));
        expect(member?.role).toBe("viewer");
    });
});
