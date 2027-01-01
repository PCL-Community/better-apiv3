import type { Locator, Page } from "@playwright/test";

export const { BASE_URL = "", APIV3_DATABASE_URL = "", APIV3CTL = "" } = process.env;
export type Scope = Page | Locator;

export function button(root: Scope, name: string) {
    return root.getByRole("button", { name, exact: true });
}

export function link(root: Scope, name: string) {
    return root.getByRole("link", { name, exact: true });
}
