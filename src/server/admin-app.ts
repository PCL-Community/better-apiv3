import { isSessionAbsoluteExpired } from "@/infrastructure/auth/session";
import type { AuthSession } from "@/infrastructure/auth/types";
import { getConfig } from "@/infrastructure/config";
import { adminAdmission, adminQuotas, boundedJson } from "@/infrastructure/http/admin-guards";
import { isEmergencyAction } from "@/infrastructure/http/admission";
import { createSecurityRoutes, requireStepUp } from "@/modules/security/routes";
import { ApiError, problemResponse, validationHook } from "@/infrastructure/http/errors";
import {
    type AppEnv,
    originGuard,
    requestContext,
    secureHeaders,
} from "@/infrastructure/http/middleware";
import { rateLimitMiddleware } from "@/infrastructure/http/rate-limit";
import { createAnnouncementRoutes } from "@/modules/announcements/routes";
import { createAuditRoutes } from "@/modules/audit/routes";
import { createAutomationAdminRoutes } from "@/modules/automation/routes";
import { createJobRoutes } from "@/modules/jobs/routes";
import { createLobbyRoutes } from "@/modules/lobby/routes";
import { createMirrorRoutes } from "@/modules/mirrors/routes";
import { createOrganizationRoutes } from "@/modules/organizations/routes";
import { createProjectRoutes } from "@/modules/projects/routes";
import { createPublishingRoutes } from "@/modules/publishing/routes";
import { createReleaseRoutes } from "@/modules/releases/routes";
import { createRepositoryRoutes } from "@/modules/repositories/routes";
import { createSigningKeyRoutes } from "@/modules/signing/routes";
import { createSparkleRoutes } from "@/modules/sparkle/routes";
import { OpenAPIHono } from "@hono/zod-openapi";

import { adminDocConfig } from "./doc-config";
import { finalizeAdminDocument } from "./finalize-document";

export type SessionGetter = (headers: Headers) => Promise<AuthSession | null>;

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function createAdminApp({ getSession }: { getSession: SessionGetter }) {
    const app = new OpenAPIHono<AppEnv>({
        defaultHook: validationHook,
    }).basePath("/api/v3");

    app.use("*", requestContext({ surface: "admin" }));
    app.use("*", secureHeaders());
    app.use("*", adminAdmission);
    app.use("*", async (c, next) => {
        const session = await getSession(c.req.raw.headers);
        if (!session) {
            throw ApiError.unauthorized();
        }
        if (isSessionAbsoluteExpired(session.session)) {
            throw ApiError.unauthorized("会话已达到最长有效期，请重新登录");
        }

        c.set("session", session);
        c.header("cache-control", "no-store");
        await next();
    });
    app.use("*", originGuard());
    app.use(
        "*",
        rateLimitMiddleware({
            bucket: "admin_write",
            limit: () => getConfig().rateLimit.adminWrite,
            keyExtractor: (c) => c.get("session").user.id,
            skip: (c) =>
                SAFE_METHODS.has(c.req.method) || isEmergencyAction(c.req.method, c.req.path),
        }),
    );

    app.use("*", adminQuotas);
    app.use("*", boundedJson);
    app.use("*", requireStepUp());
    app.route("/security", createSecurityRoutes());
    app.route("/organizations", createOrganizationRoutes());
    app.route("/organizations", createAuditRoutes());
    app.route("/organizations", createProjectRoutes());
    app.route("/organizations", createAutomationAdminRoutes());
    app.route("/organizations", createAnnouncementRoutes());
    app.route("/organizations", createLobbyRoutes());
    app.route("/organizations", createMirrorRoutes());
    app.route("/organizations", createReleaseRoutes());
    app.route("/organizations", createJobRoutes());
    app.route("/organizations", createSigningKeyRoutes());
    app.route("/organizations", createPublishingRoutes());
    app.route("/organizations", createSparkleRoutes());
    app.route("/organizations", createRepositoryRoutes());
    app.get("/openapi.json", (c) =>
        c.json(
            finalizeAdminDocument(
                app.getOpenAPI31Document(adminDocConfig) as unknown as Record<string, unknown>,
            ),
        ),
    );

    app.notFound((c) => problemResponse(c, ApiError.notFound("ROUTE_NOT_FOUND", "接口不存在")));
    app.onError((error, c) => problemResponse(c, error));

    return app;
}
