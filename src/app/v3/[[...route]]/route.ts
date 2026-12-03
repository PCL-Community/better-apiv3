import { handle } from "@hono/vercel";

import { createPublicApp } from "@/server/public-app";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const app = createPublicApp();

export const GET = handle(app);
export const OPTIONS = handle(app);
