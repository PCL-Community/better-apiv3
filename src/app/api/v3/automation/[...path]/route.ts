import { createMachineApp } from "@/modules/automation/routes";
import { handle } from "@hono/vercel";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const app = createMachineApp();
export const GET = handle(app);
export const POST = handle(app);
export const PUT = handle(app);
