import type { Locator, Page } from "@playwright/test";

export const { BASE_URL = "", APIV3_DATABASE_URL = "", APIV3CTL = "" } = process.env;
if (process.env.APIV3_BROWSER_API) {
    const { serve } = await import("./vite.ts");
    await serve(BASE_URL, process.env.APIV3_BROWSER_API);
}

export type Scope = Page | Locator;

export function button(root: Scope, name: string) {
    return root.getByRole("button", { name, exact: true });
}

export function link(root: Scope, name: string) {
    return root.getByRole("link", { name, exact: true });
}
