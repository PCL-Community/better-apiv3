import { getAuth } from "@/infrastructure/auth/auth";
import { getE2ESession } from "@/infrastructure/auth/e2e";
import { resolveSession } from "@/infrastructure/auth/session";
import { ApiReference } from "@scalar/nextjs-api-reference";
import { getTranslations } from "next-intl/server";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
    const session = getE2ESession() ?? (
        await resolveSession(getAuth(), request.headers)
    );
    if (!session) {
        return NextResponse.redirect(new URL("/login", request.url));
    }

    const t = await getTranslations("Meta");
    return ApiReference({
        url: "/api/v3/openapi.json",
        pageTitle: t("adminApiDocsTitle"),
    })();
}
