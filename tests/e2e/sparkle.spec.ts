import { expect, test } from "@playwright/test";

const org = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const project = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const path = `/admin/organizations/${org}/projects/${project}/sparkle`;

test(
    "validates and persists Sparkle configuration and preserves the channel in history",
    async ({ page }) => {
        await page.goto(path);
        const tabs = page.getByRole("navigation", { name: "Sparkle 管理" });
        await tabs.getByRole("link", { name: "设置" }).click();
        await expect(page).toHaveURL(path + "?tab=settings");
        const config = page.getByRole("form", { name: "Sparkle 设置" });
        const bundle = config.getByLabel("Bundle Identifier");
        const next = await bundle.inputValue() === "org.example.app"
            ? "org.example.test"
            : "org.example.app";
        const save = config.getByRole("button", { name: "保存配置" });
        await bundle.fill("example");
        await expect(save).toBeDisabled();
        await tabs.getByRole("link", { name: "概览" }).click();
        await page.getByRole("alertdialog").getByRole("button", { name: "继续编辑" }).click();
        await expect(bundle).toHaveValue("example");
        await bundle.fill(next);
        const url = config.getByLabel("下载地址前缀");
        await url.fill("http://cdn.example.org");
        await expect(save).toBeDisabled();
        await url.fill("https://cdn.example.org");
        await config.getByRole("checkbox", { name: /启用 Sparkle/ }).check();
        await save.click();
        await expect(page.getByText("Sparkle 配置已保存", { exact: true })).toBeVisible();
        await page.reload();
        await expect(bundle).toHaveValue(next);
        await expect(save).toBeDisabled();
        await tabs.getByRole("link", { name: "概览" }).click();
        await expect(page).toHaveURL(path + "?tab=overview");
        await expect(page.getByText(next, { exact: true })).toBeVisible();
        const channel = await page.getByRole("combobox", { name: "频道", exact: true })
            .inputValue();
        await page.getByRole("link", { name: "查看发布记录" }).click();
        await expect(page).toHaveURL(path + "?tab=publications&channel=" + channel);
        await page.reload();
        const filter = page.getByRole("combobox", { name: "频道", exact: true });
        await expect(filter).toHaveValue(channel);
        await filter.selectOption("");
        await expect(page).toHaveURL(path + "?tab=publications");
    },
);

test("shows the channel Appcast URL and history on narrow screens", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.setViewportSize({ width: 375, height: 760 });
    await page.goto(path);
    const tabs = page.getByRole("navigation", { name: "Sparkle 管理" });
    await expect(tabs.getByRole("link", { name: "概览" })).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("heading", { name: /当前生效|订阅预览/ })).toBeVisible();
    await expect(page.getByRole("heading", { name: "待处理" })).toBeVisible();
    await page.getByRole("combobox", { name: "频道", exact: true })
        .selectOption({ label: "稳定版" });
    await page.getByRole("button", { name: "复制公开 Appcast 地址" }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText()))
        .toMatch(/\/v3\/e2e\/pcl-ce\/sparkle\/stable\/appcast\.xml$/);
    await tabs.getByRole("link", { name: "发布记录" }).click();
    await expect(page)
        .toHaveURL(path + "?tab=publications&channel=dddddddd-dddd-4ddd-8ddd-dddddddddddd");
    await page.reload();
    await expect(tabs.getByRole("link", { name: "发布记录" }))
        .toHaveAttribute("aria-current", "page");
    expect(await page.evaluate(() => document.documentElement.scrollWidth))
        .toBeLessThanOrEqual(375);
});
