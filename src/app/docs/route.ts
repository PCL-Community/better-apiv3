import { ApiReference } from "@scalar/nextjs-api-reference";

export const runtime = "nodejs";

export const GET = ApiReference({
    url: "/v3/openapi.json",
    pageTitle: "better-apiv3 API 文档",
});
