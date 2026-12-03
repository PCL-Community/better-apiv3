import { buildAdminDocument, buildPublicDocument } from "@/server/openapi";
import { mkdir, writeFile } from "node:fs/promises";

async function main() {
    await mkdir("openapi", { recursive: true });

    const publicDocument = buildPublicDocument();
    const adminDocument = buildAdminDocument();

    await writeFile("openapi/public.json", `${JSON.stringify(publicDocument, null, 2)}\n`);
    await writeFile("openapi/admin.json", `${JSON.stringify(adminDocument, null, 2)}\n`);

    console.log("OpenAPI documents exported to openapi/");
}

main().catch((error) => {
    console.error(error);
    process.exit(1);
});
