import { ApiReference } from "@scalar/nextjs-api-reference";
import { getTranslations } from "next-intl/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
    const t = await getTranslations("Meta");
    return ApiReference({
        url: "/v3/openapi.json",
        pageTitle: t("apiDocsTitle"),
    })();
}
