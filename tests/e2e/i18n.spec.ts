import { expect, test } from "@playwright/test";

const ORG_ID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const PROJECT_ID = "ffffffff-ffff-4fff-8fff-ffffffffffff";

test(
    "negotiates en-US from Accept-Language when no ui-locale cookie is set",
    async ({ browser, baseURL }) => {
        const context = await browser.newContext({
            baseURL,
            locale: "en-US",
            extraHTTPHeaders: {
                "Accept-Language": "en-US,en;q=0.9",
            },
        });
        try {
            const page = await context.newPage();
            await page.goto("/admin");

            await expect(page.locator("html")).toHaveAttribute("lang", "en-US");
            await expect(page.getByRole("heading", { name: "Organizations" })).toBeVisible();
            await expect(page.getByRole("link", { name: "API Docs" })).toBeVisible();
            await expect(page.getByRole(
                "button",
                { name: "Switch interface language" },
            )).toContainText("EN");
        } finally {
            await context.close();
        }
    },
);

test(
    "switches locale between zh-CN and en-US and persists across reload and navigation",
    async ({ page }) => {
        await page.goto("/admin");

        await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
        await expect(page.getByRole("heading", { name: "组织" })).toBeVisible();

        await page.getByRole("button", { name: "切换界面语言" }).click();
        await page.getByRole("menuitemradio", { name: /English/ }).click();

        await expect(page.locator("html")).toHaveAttribute("lang", "en-US");
        await expect(page.getByRole("heading", { name: "Organizations" })).toBeVisible();

        const cookies = await page.context().cookies();
        expect(cookies.find((cookie) => cookie.name === "ui-locale")?.value).toBe("en-US");

        await page.reload();
        await expect(page.locator("html")).toHaveAttribute("lang", "en-US");
        await expect(page.getByRole("heading", { name: "Organizations" })).toBeVisible();

        await page.goto(`/admin/organizations/${ORG_ID}/projects/${PROJECT_ID}/releases`);
        await expect(page.locator("html")).toHaveAttribute("lang", "en-US");
        await expect(page.getByRole("heading", { name: "Releases" }).first()).toBeVisible();
        await expect(page.getByRole("link", { name: "Announcements", exact: true })).toBeVisible();

        await page.getByRole("button", { name: "Switch interface language" }).click();
        await page.getByRole("menuitemradio", { name: /简体中文/ }).click();

        await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
        await expect(page.getByRole("heading", { name: "版本" }).first()).toBeVisible();

        await page.reload();
        await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
        await expect(page.getByRole("heading", { name: "版本" }).first()).toBeVisible();
    },
);

test("keeps API Docs only in topbar and not duplicated inside UserMenu", async ({ page }) => {
    await page.goto("/admin");

    await expect(page.getByRole("link", { name: "API 文档" })).toHaveAttribute(
        "href",
        "/admin/docs",
    );
    await page.getByRole("button", { name: "用户菜单" }).click();
    const zhMenu = page.getByRole("menu");
    await expect(zhMenu.getByRole("menuitem", { name: "退出登录" })).toBeVisible();
    await expect(zhMenu.getByText("API 文档")).toHaveCount(0);
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "切换界面语言" }).click();
    await page.getByRole("menuitemradio", { name: /English/ }).click();
    await expect(page.locator("html")).toHaveAttribute("lang", "en-US");

    await expect(page.getByRole("link", { name: "API Docs" })).toHaveAttribute(
        "href",
        "/admin/docs",
    );
    await page.getByRole("button", { name: "User menu" }).click();
    const enMenu = page.getByRole("menu");
    await expect(enMenu.getByRole("menuitem", { name: "Sign out" })).toBeVisible();
    await expect(enMenu.getByText("API Docs")).toHaveCount(0);
});

test(
    "has no horizontal overflow on 390px mobile viewport in en-US",
    async ({ browser, baseURL }) => {
        const context = await browser.newContext({
            baseURL,
            locale: "en-US",
            viewport: { width: 390, height: 844 },
            extraHTTPHeaders: {
                "Accept-Language": "en-US,en;q=0.9",
            },
        });
        try {
            const page = await context.newPage();
            await page.goto(`/admin/organizations/${ORG_ID}/projects/${PROJECT_ID}`);
            await expect(page.locator("html")).toHaveAttribute("lang", "en-US");

            const overflow = await page.evaluate(() => (
                document.documentElement.scrollWidth - window.innerWidth
            ));
            expect(overflow).toBeLessThanOrEqual(1);
        } finally {
            await context.close();
        }
    },
);
