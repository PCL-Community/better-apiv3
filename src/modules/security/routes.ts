import { getDb } from "@/infrastructure/db";
import { organizations, passkeyEnrollments, projects } from "@/infrastructure/db/schema";
import { getConfig } from "@/infrastructure/config";
import { ApiError } from "@/infrastructure/http/errors";
import type { AppEnv } from "@/infrastructure/http/middleware";
import { requireOrganizationRole } from "@/modules/access/service";
import { OpenAPIHono } from "@hono/zod-openapi";
import {
    generateAuthenticationOptions,
    type AuthenticationResponseJSON,
    type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { and, eq } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { z } from "zod";

import { confirmedPolicy, sensitiveAction } from "./policy";
import { describeChange } from "./summary";
import {
    digest,
    endSessions,
    finishRegistration,
    listKeys,
    relyingParty,
    removePasskey,
    saveChallenge,
    securitySummary,
    startRegistration,
    verifyStepUp,
} from "./service";

function decodeProof(header: string) {
    try {
        if (header.length <= 8192) {
            const proof = JSON.parse(
                Buffer.from(header, "base64url").toString("utf-8"),
            ) as AuthenticationResponseJSON;
            if (typeof proof?.id === "string" && proof.type === "public-key") {
                return proof;
            }
        }
    } catch {
        throw ApiError.badRequest("INVALID_PASSKEY", "通行密钥响应格式无效");
    }
    throw ApiError.badRequest("INVALID_PASSKEY", "通行密钥响应格式无效");
}

async function scopeFor(userId: string, path: string) {
    const [, , , root, org, group, project] = path.split("/");
    if (root === "security") {
        return { organizationId: null, version: null, accessVersion: null, labels: [] };
    }
    const organizationId = z.uuid().parse(org);
    const access = await requireOrganizationRole(userId, organizationId, "owner");
    const [organization] = await getDb()
        .select({ name: organizations.name })
        .from(organizations)
        .where(eq(organizations.id, organizationId));
    if (!organization) {
        throw ApiError.notFound();
    }
    const labels = [organization.name];
    if (group === "projects") {
        const [row] = await getDb()
            .select({ name: projects.name })
            .from(projects)
            .where(
                and(
                    eq(projects.organizationId, organizationId),
                    eq(projects.id, z.uuid().parse(project)),
                ),
            );
        if (!row) {
            throw ApiError.notFound();
        }
        labels.push(row.name);
    }
    return {
        organizationId,
        version: access.policyVersion,
        accessVersion: access.accessVersion,
        labels,
    };
}

export function requireStepUp(): MiddlewareHandler<AppEnv> {
    return async (c, next) => {
        const action = sensitiveAction(c.req.method, c.req.path);
        if (!action) {
            return next();
        }
        const auth = c.get("session");
        const userId = auth.user.id;
        const sessionId = auth.session.id;
        const keys = await listKeys(userId);
        if (!keys.length) {
            if (action === "register") {
                return next();
            }
            const [pending] = await getDb()
                .select({ userId: passkeyEnrollments.userId })
                .from(passkeyEnrollments)
                .where(eq(passkeyEnrollments.userId, userId));
            if (
                pending
                || getConfig().security.requirePasskey
                || action === "remove"
                || c.req.header("x-apiv3-step-up")
            ) {
                throw new ApiError(428, "PASSKEY_REQUIRED", "请先在账号安全中登记通行密钥");
            }
            return confirmedPolicy.run({ userId, staged: true }, next);
        }
        const scope = await scopeFor(userId, c.req.path);
        const body = await c.req.text();
        const changes = await describeChange(action, c.req.path, body, keys);
        const binding = digest(
            userId,
            sessionId,
            c.req.method,
            c.req.url,
            body,
            c.req.header("if-match"),
            scope,
            changes,
            keys.map((k) => k.id),
        );
        const proof = c.req.header("x-apiv3-step-up");
        if (!proof) {
            const options = await generateAuthenticationOptions({
                rpID: relyingParty().expectedRPID,
                userVerification: "required",
                allowCredentials: keys.map((k) => ({ id: k.credentialId })),
                timeout: 120_000,
            });
            await saveChallenge(getDb(), auth, "confirm", options.challenge, binding);
            throw new ApiError(428, "CONFIRM_ACTION", "请使用通行密钥确认操作", {
                action,
                options,
                changes,
                labels: scope.labels,
            });
        }
        const passkeyId = await verifyStepUp(auth, decodeProof(proof), binding, c.get("requestId"));
        return confirmedPolicy.run({ userId, sessionId, passkeyId, ...scope }, next);
    };
}

const label = z.string().trim().min(1).max(60);
const registration = z.strictObject({ label, code: z.string().trim().max(80).optional() });
const complete = z.strictObject({
    label,
    response: z.custom<RegistrationResponseJSON>((v) => !!v && typeof v === "object" && "id" in v),
});
export function createSecurityRoutes() {
    const app = new OpenAPIHono<AppEnv>();
    app.get("/", async (c) => c.json(await securitySummary(c.get("session"))));
    app.delete("/sessions/:id", async (c) => {
        const id = z.union([z.literal("others"), z.string().length(43)]).parse(c.req.param("id"));
        await endSessions(c.get("session"), id, c.get("requestId"));
        return c.body(null, 204);
    });
    app.post("/passkeys/options", async (c) => {
        const { label, code } = registration.parse(await c.req.json());
        return c.json(await startRegistration(c.get("session"), label, code));
    });
    app.post("/passkeys", async (c) => {
        const { label, response } = complete.parse(await c.req.json());
        await finishRegistration(c.get("session"), label, response, c.get("requestId"));
        return c.body(null, 204);
    });
    app.delete("/passkeys/:id", async (c) => {
        await removePasskey(
            c.get("session"),
            z.uuid().parse(c.req.param("id")),
            c.get("requestId"),
        );
        return c.body(null, 204);
    });
    return app;
}
