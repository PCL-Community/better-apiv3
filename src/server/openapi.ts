import { createAdminApp } from "./admin-app";
import { adminDocConfig, publicDocConfig } from "./doc-config";
import { finalizeAdminDocument } from "./finalize-document";
import { createPublicApp } from "./public-app";

export function buildPublicDocument() {
    return createPublicApp().getOpenAPI31Document(publicDocConfig);
}

export function buildAdminDocument() {
    return finalizeAdminDocument(
        createAdminApp({
            getSession: async () => null,
        }).getOpenAPI31Document(adminDocConfig) as unknown as Record<string, unknown>,
    );
}
