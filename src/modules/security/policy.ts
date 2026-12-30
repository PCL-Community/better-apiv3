import type { Database } from "@/infrastructure/db";
import {
    organizationAccessVersions as versions,
    organizations,
    passkeyEnrollments,
    passkeys,
    session,
    user,
} from "@/infrastructure/db/schema";
import { ApiError } from "@/infrastructure/http/errors";
import { and, eq, gt } from "drizzle-orm";
import { AsyncLocalStorage } from "node:async_hooks";

type Policy = {
    organizationId: string | null;
    version: number | null;
    accessVersion: number | null;
    userId: string;
    sessionId: string;
    passkeyId: string;
};

export const confirmedPolicy = new AsyncLocalStorage<Policy | { userId: string; staged: true }>();

export function sensitiveAction(method: string, path: string) {
    if (method === "POST" && path === "/api/v3/security/passkeys/options") {
        return "register";
    }
    if (method === "DELETE" && path.startsWith("/api/v3/security/passkeys/")) {
        return "remove";
    }
    const [, , , root, org, group, project, section, operation] = path.split("/");
    if (!org || root !== "organizations") {
        return;
    }
    if (group === "members" && (method === "POST" || method === "PATCH")) {
        return "members";
    }
    if (group === "access-rules" && (method === "POST" || method === "DELETE")) {
        return "rules";
    }
    if (group !== "projects" || !project) {
        return;
    }
    if (section === "signing-keys" && (method === "POST" || method === "PATCH")) {
        return "keys";
    }
    if (method === "PUT" && section === "automation") {
        if (operation === "repository") {
            return "repository";
        }
        if (operation === "delegation") {
            return "delegation";
        }
        return "policy";
    }
}

export async function assertCurrentPolicy(tx: Pick<Database, "select">, orgId: string | null) {
    const expected = confirmedPolicy.getStore();
    if ((!expected || "staged" in expected) && orgId === null) {
        throw ApiError.forbidden("PASSKEY_REQUIRED", "请使用通行密钥确认操作");
    }
    if (!expected) {
        return;
    }
    if ("staged" in expected) {
        const [actor] = await tx
            .select({ id: user.id })
            .from(user)
            .where(eq(user.id, expected.userId))
            .for("share");
        if (!actor) {
            throw ApiError.unauthorized();
        }
        const [state] = await tx
            .select({ key: passkeys.id, enrolling: passkeyEnrollments.userId })
            .from(user)
            .leftJoin(passkeys, eq(passkeys.userId, user.id))
            .leftJoin(passkeyEnrollments, eq(passkeyEnrollments.userId, user.id))
            .where(eq(user.id, actor.id))
            .limit(1);
        if (!state || state.key || state.enrolling) {
            throw ApiError.conflict("POLICY_CHANGED", "账号安全设置已变更，请重新确认");
        }
        return;
    }

    const [active] = await tx
        .select({ id: passkeys.id })
        .from(passkeys)
        .innerJoin(session, eq(passkeys.userId, session.userId))
        .where(
            and(
                eq(passkeys.userId, expected.userId),
                eq(passkeys.id, expected.passkeyId),
                eq(session.id, expected.sessionId),
                gt(session.expiresAt, new Date()),
            ),
        )
        .for("share");
    if (!active || orgId !== expected.organizationId) {
        throw ApiError.unauthorized();
    }
    if (!orgId) {
        return;
    }
    const [row] = await tx
        .select({ version: organizations.policyVersion, accessVersion: versions.version })
        .from(organizations)
        .leftJoin(
            versions,
            and(
                eq(versions.organizationId, organizations.id),
                eq(versions.userId, expected.userId),
            ),
        )
        .where(eq(organizations.id, orgId));
    if (row?.version !== expected.version || (row?.accessVersion ?? 0) !== expected.accessVersion) {
        throw ApiError.conflict("POLICY_CHANGED", "组织权限或配置已变更，请重新确认");
    }
}
