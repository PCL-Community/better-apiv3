import { getDb } from "@/infrastructure/db";
import { auditLogs } from "@/infrastructure/db/schema";
import { listOrganizationAuditLogs } from "@/modules/audit/service";
import { createPublicApp } from "@/server/public-app";
import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";

import { createTestAdminApp, jsonHeaders, makeSession } from "../helpers/app";
import {
    addGithubAccount,
    addGrant,
    addMember,
    addRule,
    createOrganization,
    createUser,
    truncateAll,
} from "../helpers/db";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";

const ownerId = "user_owner";
const viewerId = "user_viewer";
const outsiderId = "user_outsider";

async function seedOrganizations() {
    await createUser({ id: ownerId, name: "Owner", email: "owner@example.com" });
    await createUser({ id: viewerId, name: "Viewer", email: "viewer@example.com" });
    await createUser({
        id: outsiderId,
        name: "Outsider",
        email: "outsider@example.com",
    });

    await createOrganization({ id: ORG_A, slug: "acme", name: "Acme" });
    await createOrganization({ id: ORG_B, slug: "other", name: "Other" });

    await addMember({ organizationId: ORG_A, userId: ownerId, role: "owner" });
    await addMember({ organizationId: ORG_A, userId: viewerId, role: "viewer" });
    await addMember({ organizationId: ORG_B, userId: viewerId, role: "owner" });
}

describe("organizations API", () => {
    beforeEach(async () => {
        await truncateAll();
        await seedOrganizations();
    });

    it("paginates across a transaction without losing sub-millisecond timestamps", async () => {
        await getDb()
            .insert(auditLogs)
            .values(
                Array.from({ length: 65 }, () => ({
                    organizationId: ORG_A,
                    action: "announcement.translation_updated",
                    createdAt: sql`'2026-12-27T12:01:41.589826Z'::timestamptz`,
                })),
            );
        const full = await listOrganizationAuditLogs(ownerId, ORG_A, { limit: 100 });
        const first = await listOrganizationAuditLogs(ownerId, ORG_A, { limit: 50 });
        const rest = await listOrganizationAuditLogs(ownerId, ORG_A, {
            limit: 50,
            cursor: first.nextCursor!,
        });
        expect(rest.items).toHaveLength(15);
        expect([...first.items, ...rest.items]).toEqual(full.items);
    });

    it("lists only organizations the user can access", async () => {
        const app = createTestAdminApp(
            makeSession({ userId: ownerId, name: "Owner", email: "owner@example.com" }),
        );

        const response = await app.request("/api/v3/organizations");
        expect(response.status).toBe(200);

        const body = (await response.json()) as {
            items: Array<{ id: string; role: string }>;
        };
        expect(body.items).toHaveLength(1);
        expect(body.items[0]?.id).toBe(ORG_A);
        expect(body.items[0]?.role).toBe("owner");
    });

    it("returns 403 when a viewer updates organization settings", async () => {
        const app = createTestAdminApp(
            makeSession({ userId: viewerId, name: "Viewer", email: "viewer@example.com" }),
        );

        const response = await app.request(`/api/v3/organizations/${ORG_A}`, {
            method: "PATCH",
            headers: jsonHeaders,
            body: JSON.stringify({ name: "Renamed" }),
        });

        expect(response.status).toBe(403);
        const body = (await response.json()) as { code: string };
        expect(body.code).toBe("INSUFFICIENT_ROLE");
    });

    it("lets an owner rename the organization and writes an audit row", async () => {
        const app = createTestAdminApp(
            makeSession({ userId: ownerId, name: "Owner", email: "owner@example.com" }),
        );

        const response = await app.request(`/api/v3/organizations/${ORG_A}`, {
            method: "PATCH",
            headers: jsonHeaders,
            body: JSON.stringify({ name: "Acme Rebuilt" }),
        });

        expect(response.status).toBe(200);
        const body = (await response.json()) as { name: string };
        expect(body.name).toBe("Acme Rebuilt");

        const auditRows = await getDb()
            .select()
            .from(auditLogs)
            .where(eq(auditLogs.action, "organization.updated"));
        expect(auditRows).toHaveLength(1);
        expect(auditRows[0]?.actorUserId).toBe(ownerId);
    });

    it("returns problem+json for invalid request bodies", async () => {
        const app = createTestAdminApp(
            makeSession({ userId: ownerId, name: "Owner", email: "owner@example.com" }),
        );

        const response = await app.request(`/api/v3/organizations/${ORG_A}`, {
            method: "PATCH",
            headers: jsonHeaders,
            body: JSON.stringify({ name: "" }),
        });

        expect(response.status).toBe(400);
        expect(response.headers.get("content-type")).toContain("application/problem+json");

        const body = (await response.json()) as {
            code: string;
            errors?: Array<{ path: string; message: string }>;
        };
        expect(body.code).toBe("VALIDATION_ERROR");
        expect(body.errors?.length).toBeGreaterThan(0);
    });

    it("hides organizations outside the user's scope with 404", async () => {
        const app = createTestAdminApp(
            makeSession({ userId: ownerId, name: "Owner", email: "owner@example.com" }),
        );

        const response = await app.request(`/api/v3/organizations/${ORG_B}`);
        expect(response.status).toBe(404);
        expect(response.headers.get("content-type")).toContain("application/problem+json");

        const body = (await response.json()) as { code: string };
        expect(body.code).toBe("ORGANIZATION_NOT_FOUND");
    });

    it("lists members and applies an explicit role change", async () => {
        const app = createTestAdminApp(
            makeSession({ userId: ownerId, name: "Owner", email: "owner@example.com" }),
        );

        const listResponse = await app.request(`/api/v3/organizations/${ORG_A}/members`);
        expect(listResponse.status).toBe(200);
        const listBody = (await listResponse.json()) as {
            items: Array<{ userId: string; effectiveRole: string | null }>;
        };
        expect(listBody.items.map((item) => item.userId)).toContain(viewerId);

        const updateResponse = await app.request(
            `/api/v3/organizations/${ORG_A}/members/${viewerId}`,
            {
                method: "PATCH",
                headers: jsonHeaders,
                body: JSON.stringify({ role: "editor" }),
            },
        );

        expect(updateResponse.status).toBe(200);
        const updateBody = (await updateResponse.json()) as {
            effectiveRole: string;
            explicitRole: string;
        };
        expect(updateBody.effectiveRole).toBe("editor");
        expect(updateBody.explicitRole).toBe("editor");
    });

    it("refuses to remove the last owner", async () => {
        const app = createTestAdminApp(
            makeSession({ userId: ownerId, name: "Owner", email: "owner@example.com" }),
        );

        const response = await app.request(`/api/v3/organizations/${ORG_A}/members/${ownerId}`, {
            method: "PATCH",
            headers: jsonHeaders,
            body: JSON.stringify({ role: "viewer" }),
        });

        expect(response.status).toBe(409);
        const body = (await response.json()) as { code: string };
        expect(body.code).toBe("LAST_OWNER");
    });

    it("derives access from a GitHub role grant", async () => {
        await createUser({
            id: "user_granted",
            name: "Granted",
            email: "granted@example.com",
        });
        await addRule({
            id: "33333333-3333-4333-8333-333333333333",
            organizationId: ORG_A,
            githubUserId: "999",
            role: "maintainer",
        });
        await addGrant({
            organizationId: ORG_A,
            userId: "user_granted",
            ruleId: "33333333-3333-4333-8333-333333333333",
            role: "maintainer",
        });

        const app = createTestAdminApp(
            makeSession({
                userId: "user_granted",
                name: "Granted",
                email: "granted@example.com",
            }),
        );

        const response = await app.request("/api/v3/organizations");
        expect(response.status).toBe(200);

        const body = (await response.json()) as {
            items: Array<{ id: string; role: string }>;
        };
        expect(body.items).toHaveLength(1);
        expect(body.items[0]?.id).toBe(ORG_A);
        expect(body.items[0]?.role).toBe("maintainer");
    });

    it("adds a member by GitHub numeric ID", async () => {
        await createUser({
            id: "user_github_member",
            name: "GitHub Member",
            email: "github-member@example.com",
        });
        await addGithubAccount({
            id: "account_github_member",
            userId: "user_github_member",
            githubId: "555000111",
        });

        const app = createTestAdminApp(
            makeSession({ userId: ownerId, name: "Owner", email: "owner@example.com" }),
        );

        const response = await app.request(`/api/v3/organizations/${ORG_A}/members`, {
            method: "POST",
            headers: jsonHeaders,
            body: JSON.stringify({ githubId: "555000111", role: "viewer" }),
        });

        expect(response.status).toBe(201);
        const body = (await response.json()) as {
            userId: string;
            effectiveRole: string;
        };
        expect(body.userId).toBe("user_github_member");
        expect(body.effectiveRole).toBe("viewer");
    });

    it("returns 404 when adding a GitHub account that never signed in", async () => {
        const app = createTestAdminApp(
            makeSession({ userId: ownerId, name: "Owner", email: "owner@example.com" }),
        );

        const response = await app.request(`/api/v3/organizations/${ORG_A}/members`, {
            method: "POST",
            headers: jsonHeaders,
            body: JSON.stringify({ githubId: "999000111", role: "viewer" }),
        });

        expect(response.status).toBe(404);
        const body = (await response.json()) as { code: string };
        expect(body.code).toBe("GITHUB_ACCOUNT_NOT_FOUND");
    });

    it("creates and deletes a GitHub team access rule", async () => {
        const app = createTestAdminApp(
            makeSession({ userId: ownerId, name: "Owner", email: "owner@example.com" }),
        );

        const createResponse = await app.request(`/api/v3/organizations/${ORG_A}/access-rules`, {
            method: "POST",
            headers: jsonHeaders,
            body: JSON.stringify({
                kind: "github_team",
                githubOrgSlug: "Acme",
                githubTeamSlug: "Release",
                role: "editor",
            }),
        });

        expect(createResponse.status).toBe(201);
        const created = (await createResponse.json()) as {
            id: string;
            githubOrgSlug: string;
            githubTeamSlug: string;
        };
        expect(created.githubOrgSlug).toBe("acme");
        expect(created.githubTeamSlug).toBe("release");

        const listResponse = await app.request(`/api/v3/organizations/${ORG_A}/access-rules`);
        expect(listResponse.status).toBe(200);
        const list = (await listResponse.json()) as { items: Array<{ id: string }> };
        expect(list.items.some((item) => item.id === created.id)).toBe(true);

        const deleteResponse = await app.request(
            `/api/v3/organizations/${ORG_A}/access-rules/${created.id}`,
            { method: "DELETE", headers: jsonHeaders },
        );
        expect(deleteResponse.status).toBe(204);

        const afterDelete = (await (
            await app.request(`/api/v3/organizations/${ORG_A}/access-rules`)
        ).json()) as { items: Array<{ id: string }> };
        expect(afterDelete.items.some((item) => item.id === created.id)).toBe(false);
    });

    it("rejects access rule management by non-owners", async () => {
        const app = createTestAdminApp(
            makeSession({ userId: viewerId, name: "Viewer", email: "viewer@example.com" }),
        );

        const response = await app.request(`/api/v3/organizations/${ORG_A}/access-rules`, {
            method: "POST",
            headers: jsonHeaders,
            body: JSON.stringify({
                kind: "github_user",
                githubUserId: "123",
                role: "viewer",
            }),
        });

        expect(response.status).toBe(403);
    });

    it("rejects sessions older than twelve hours", async () => {
        const app = createTestAdminApp(
            makeSession({
                userId: ownerId,
                createdAt: new Date(Date.now() - 13 * 60 * 60 * 1000),
            }),
        );

        const response = await app.request("/api/v3/organizations");
        expect(response.status).toBe(401);
    });

    it("serves a protected admin OpenAPI document", async () => {
        const app = createTestAdminApp(
            makeSession({ userId: ownerId, name: "Owner", email: "owner@example.com" }),
        );

        const response = await app.request("/api/v3/openapi.json");
        expect(response.status).toBe(200);

        const body = (await response.json()) as {
            openapi: string;
            components?: { securitySchemes?: { cookieAuth?: unknown } };
        };
        expect(body.openapi).toBe("3.1.0");
        expect(body.components?.securitySchemes?.cookieAuth).toBeTruthy();
    });

    it("serves a public OpenAPI document without authentication", async () => {
        const publicApp = createPublicApp();
        const response = await publicApp.request("/v3/openapi.json");

        expect(response.status).toBe(200);
        const body = (await response.json()) as {
            openapi: string;
            paths: Record<string, unknown>;
        };
        expect(body.openapi).toBe("3.1.0");
        expect(body.paths["/v3/health"]).toBeTruthy();
    });
});
