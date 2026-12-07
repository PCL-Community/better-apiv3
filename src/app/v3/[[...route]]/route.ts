import { createPublicApp } from "@/server/public-app";
import { handle } from "@hono/vercel";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const app = createPublicApp();

export const GET = handle(app);
export const HEAD = handle(app);
export const POST = handle(app);
export const OPTIONS = handle(app);
