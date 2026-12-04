import { adminDocConfig } from "./doc-config";

export function finalizeAdminDocument(document: Record<string, unknown>) {
    const components = (
                           document.components as Record<string, unknown> | undefined
                       ) ?? {};

    return {
        ...document,
        components: {
            ...components,
            securitySchemes: adminDocConfig.components.securitySchemes,
        },
    };
}
