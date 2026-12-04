import { getAuth } from "@/infrastructure/auth/auth";
import { getE2ESession } from "@/infrastructure/auth/e2e";
import { resolveSession } from "@/infrastructure/auth/session";
import { createAdminApp } from "@/server/admin-app";
import { handle } from "@hono/vercel";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const app = createAdminApp({
    getSession: async (headers) => getE2ESession() ?? resolveSession(getAuth(), headers),
});

export const GET = handle(app);
export const POST = handle(app);
export const PUT = handle(app);
export const PATCH = handle(app);
export const DELETE = handle(app);
export const OPTIONS = handle(app);
