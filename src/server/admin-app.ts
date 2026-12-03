import { OpenAPIHono } from "@hono/zod-openapi";

import { isSessionAbsoluteExpired } from "@/infrastructure/auth/session";
import type { AuthSession } from "@/infrastructure/auth/types";
import { ApiError, problemResponse, validationHook } from "@/infrastructure/http/errors";
import {
  originGuard,
  requestContext,
  secureHeaders,
  type AppEnv,
} from "@/infrastructure/http/middleware";
import { createOrganizationRoutes } from "@/modules/organizations/routes";

import { adminDocConfig } from "./doc-config";
import { finalizeAdminDocument } from "./finalize-document";

export type SessionGetter = (headers: Headers) => Promise<AuthSession | null>;

export function createAdminApp({ getSession }: { getSession: SessionGetter }) {
  const app = new OpenAPIHono<AppEnv>({
    defaultHook: validationHook,
  }).basePath("/api/v3");

  app.use("*", requestContext());
  app.use("*", secureHeaders());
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

  app.route("/organizations", createOrganizationRoutes());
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
