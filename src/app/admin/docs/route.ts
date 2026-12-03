import { ApiReference } from "@scalar/nextjs-api-reference";
import { NextResponse } from "next/server";

import { getAuth } from "@/infrastructure/auth/auth";
import { resolveSession } from "@/infrastructure/auth/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const session = await resolveSession(getAuth(), request.headers);
  if (!session) {
    return NextResponse.redirect(new URL("/login", request.url));
  }

  return ApiReference({
    url: "/api/v3/openapi.json",
    pageTitle: "better-apiv3 管理 API 文档",
  })();
}
