import { handle } from "@hono/vercel";

import { getAuth } from "@/infrastructure/auth/auth";
import { resolveSession } from "@/infrastructure/auth/session";
import { createAdminApp } from "@/server/admin-app";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const app = createAdminApp({
  getSession: (headers) => resolveSession(getAuth(), headers),
});

export const GET = handle(app);
export const POST = handle(app);
export const PUT = handle(app);
export const PATCH = handle(app);
export const DELETE = handle(app);
export const OPTIONS = handle(app);
