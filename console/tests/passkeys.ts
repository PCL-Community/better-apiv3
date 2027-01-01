import { BASE_URL, APIV3_DATABASE_URL, APIV3CTL } from "./fixture.ts";
import type { Page } from "@playwright/test";
import { expect } from "@playwright/test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

export async function enrollTestPasskey(page: Page, locale: string) {
    const fixture = new URL(APIV3_DATABASE_URL);
    assert.match(fixture.pathname, /_test$/);
    assert.match(fixture.searchParams.get("options") ?? "", /search_path=auth_[a-f0-9]{32}$/);
    assert.match(BASE_URL, /^http:\/\/localhost:\d+$/);
    assert.equal(new URL(page.url()).origin, BASE_URL);

    const cdp = await page.context().newCDPSession(page);
    await cdp.send("WebAuthn.enable");
    await cdp.send("WebAuthn.addVirtualAuthenticator", {
        options: {
            protocol: "ctap2",
            transport: "internal",
            hasResidentKey: true,
            hasUserVerification: true,
            isUserVerified: true,
            automaticPresenceSimulation: true,
        },
    });

    const zh = locale === "zh-CN";
    const dialog = page.getByRole("dialog");

    await page.goto("/admin/security");
    await page.getByRole("button", { name: zh ? "添加通行密钥" : "Add a passkey" }).click();
    await dialog.getByLabel(zh ? "通行密钥名称" : "Passkey name").fill("Test");

    const code = execFileSync(APIV3CTL, ["enroll", "71"], { encoding: "utf8" }).trim();
    await dialog.getByLabel(zh ? "一次性设置码" : "One-time setup code").fill(code);
    await dialog.getByRole("button", { name: zh ? "继续" : "Continue", exact: true }).click();
    await expect(page.getByText("Test", { exact: true })).toBeVisible();
}
