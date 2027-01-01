import { BASE_URL, APIV3_DATABASE_URL, APIV3CTL, button } from "./fixture.ts";
import type { Browser, Page, CDPSession } from "@playwright/test";
import { chromium, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";

async function login(browser: Browser, width: number) {
    const context = await browser.newContext({
        baseURL: BASE_URL,
        locale: "zh-CN",
        viewport: { width, height: 900 },
    });
    const page = await context.newPage();
    page.setDefaultTimeout(7000);

    await page.goto("/login?destination=/admin/security");
    await page.getByRole("button", { name: /GitHub/ }).click();
    await expect(page).toHaveURL(`${BASE_URL}/admin/security`);
    await expect(page.getByText("当前设备", { exact: true })).toBeVisible();

    return page;
}

async function device(cdp: CDPSession) {
    const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
        options: {
            protocol: "ctap2",
            transport: "internal",
            hasResidentKey: true,
            hasUserVerification: true,
            isUserVerified: true,
            automaticPresenceSimulation: true,
        },
    });

    return authenticatorId;
}

async function assertFits(page: Page) {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
}

test(
    "Rust console registers and confirms passkeys and signs out other devices",
    {
        skip:
            !(BASE_URL && APIV3CTL) && "run cargo test --lib console::tests::browser -- --ignored",
    },
    async (t) => {
        assert.match(BASE_URL, /^http:\/\/localhost:\d+$/);

        const fixture = new URL(APIV3_DATABASE_URL);
        assert.match(fixture.pathname, /_test$/);
        assert.match(fixture.searchParams.get("options") ?? "", /search_path=auth_[a-f0-9]{32}$/);

        const browser = await chromium.launch({
            executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH,
        });
        t.after(() => browser.close());

        const phone = await login(browser, 375);
        await assertFits(phone);

        const page = await login(browser, 1280);
        const cdp = await page.context().newCDPSession(page);
        await cdp.send("WebAuthn.enable");
        const first = await device(cdp);

        const dialog = page.getByRole("dialog");
        const add = button(page, "添加通行密钥");
        const prompt = page.getByRole("alertdialog");
        const consent = button(prompt, "使用通行密钥确认");
        const next = button(dialog, "继续");

        await add.click();
        await expect(dialog.getByText("apiv3ctl enroll 71")).toBeVisible();

        await dialog.getByLabel("通行密钥名称").fill("Laptop");
        await expect(next).toBeDisabled();

        const enroll = execFileSync(APIV3CTL, ["enroll", "71"], { encoding: "utf8" }).trim();
        await dialog.getByLabel("一次性设置码").fill(enroll);
        await next.click();
        await expect(page.getByText("Laptop", { exact: true })).toBeVisible();
        await expect(button(page, "移除")).toHaveCount(0);

        await add.click();
        await expect(dialog.getByLabel("一次性设置码")).toHaveCount(0);

        await dialog.getByLabel("通行密钥名称").fill("Tablet");

        // Present the second device only after the first one has confirmed enrollment.
        await page.route("**/control/security/register", async (route) => {
            if (route.request().postDataJSON().proof) {
                await cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId: first });
                await device(cdp);
            }

            await route.continue();
        });

        await next.click();
        await expect(prompt).toContainText("Tablet");

        await consent.click();
        await expect(
            page.locator(".gh-box-row").getByText("Tablet", { exact: true }),
        ).toBeVisible();

        await button(page.locator(".gh-box-row").filter({ hasText: "Laptop" }), "移除").click();
        await expect(prompt).toContainText("Laptop");

        await consent.click();
        await expect(page.getByText("已移除通行密钥")).toBeVisible();
        await expect(page.getByText("Tablet", { exact: true })).toBeVisible();
        await expect(page.getByText("Laptop", { exact: true })).toHaveCount(0);
        await expect(button(page, "移除")).toHaveCount(0);

        await phone.reload();
        await expect(phone.getByText("Tablet", { exact: true })).toBeVisible();

        await assertFits(phone);
        await button(page.getByRole("main"), "退出登录").click();
        await button(prompt, "退出登录").click();
        await expect(page.getByText("已退出所选设备")).toBeVisible();
        await expect(page.getByText("当前设备", { exact: true })).toBeVisible();
        await expect(button(page, "退出其他设备")).toHaveCount(0);

        await phone.reload();
        await expect(phone).toHaveURL(/\/login\?/);
    },
);
