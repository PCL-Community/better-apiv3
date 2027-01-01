import { BASE_URL, APIV3_DATABASE_URL, button, link } from "./fixture.ts";
import { chromium, expect } from "@playwright/test";
import assert from "node:assert/strict";
import test from "node:test";
import { enrollTestPasskey } from "./passkeys.ts";

test("Create a project and manage its languages, destinations and channels", async (t) => {
    assert.match(BASE_URL, /^http:\/\/localhost:\d+$/);

    const fixture = new URL(APIV3_DATABASE_URL);
    assert.match(fixture.pathname, /_test$/);
    assert.match(fixture.searchParams.get("options") ?? "", /search_path=auth_[a-f0-9]{32}$/);

    const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH });
    t.after(() => browser.close());

    const page = await browser.newPage({ baseURL: BASE_URL, locale: "zh-CN" });
    page.setDefaultTimeout(6000);
    const failures: string[] = [];
    page.on("pageerror", (e) => failures.push(e.message));
    const main = page.getByRole("main");
    const dialog = page.getByRole("dialog");

    await page.goto("/login");
    await page.getByRole("button", { name: /GitHub/ }).click();
    await expect(link(main, "Test organization")).toBeVisible();
    await enrollTestPasskey(page, "zh-CN");
    await page.goto("/admin");
    await link(main, "Test organization").click();
    await link(page, "组织设置").click();
    await main.getByLabel("组织名称", { exact: true }).fill("Sample organization");
    await button(main, "保存设置").click();
    await expect(page.getByText("组织名称已更新")).toBeVisible();

    await page.locator(`a[href$="/projects"]`).first().click();
    await button(main, "新建项目").first().click();
    await dialog.getByLabel("项目名称").fill("App");
    await dialog.getByLabel("slug").fill("Invalid slug");
    await button(dialog, "创建项目").click();
    await expect(dialog.getByLabel("slug")).toHaveAttribute("aria-invalid", "true");

    await dialog.getByLabel("slug").fill("app");
    await dialog.getByLabel("语言代码").fill("en_US");
    await dialog.getByLabel("语言代码").press("Enter");
    await expect(dialog.getByText("en-US", { exact: true })).toBeVisible();

    await button(dialog, "创建项目").click();
    await expect(page.getByRole("heading", { name: "App", exact: true })).toBeVisible();

    const app = page.url();

    await page.goto(`${app}/settings`);
    await main.getByLabel("项目名称").fill("Sample App");
    await button(main, "保存设置").click();
    await expect(page.getByText("项目设置已更新")).toBeVisible();

    await page.goto(`${app}/settings/locales`);
    await main.getByLabel("语言代码").fill("fr-CA");
    await main.getByLabel("语言代码").press("Enter");
    await button(main, "将 en-US 设为默认语言").click();
    await button(main, "保存设置").click();
    await expect(page.getByText("项目设置已更新")).toBeVisible();

    await page.reload();
    await expect(main.getByText("fr-CA", { exact: true })).toBeVisible();
    await expect(button(main, "将 zh-CN 设为默认语言")).toBeVisible();

    await page.goto(`${app}/targets`);
    await expect(main.locator(`a[href$="/settings/repository"]`).first()).toBeVisible();

    await main.locator('a[href$="/settings/repository"]').first().click();
    await page.getByRole("combobox", { name: "代码仓库" }).selectOption("sample/project");
    await expect(page.getByRole("combobox", { name: "受保护分支" })).toHaveValue("dev");

    await button(main, "关联并导入").click();
    await button(page.getByRole("alertdialog"), "使用通行密钥确认").click();
    await expect(main.getByText("build.yml", { exact: true })).toBeVisible();

    await page.goto(`${app}/targets`);
    await expect(main.getByRole("row").filter({ hasText: "arm64" })).toHaveCount(3);

    await page.goto(`${app}/channels`);
    await button(main, "新建频道").click();
    await dialog.getByLabel("显示名称").fill("Preview");
    await dialog.getByLabel("频道标识").fill("preview");
    await button(dialog, "创建频道").click();
    await expect(main.getByText("Preview", { exact: true })).toBeVisible();

    const response = await page.request.get("/v3/lab/app/");
    assert.equal(response.status(), 200);

    const {
        project,
        channels,
        targets,
    }: {
        project: { name: string; defaultLocale: string; supportedLocales: string[] };
        channels: { slug: string; name: string }[];
        targets: { platform: string; arch: string; packageFormat: string; delivery: string }[];
    } = await response.json();
    assert.equal(project.name, "Sample App");
    assert.equal(project.defaultLocale, "en-US");
    assert.ok(project.supportedLocales.includes("fr-CA"));
    assert.ok(channels.some((channel) => channel.slug === "preview" && channel.name === "Preview"));
    assert.ok(
        targets.some(
            (target) =>
                target.platform === "linux"
                && target.arch === "arm64"
                && target.packageFormat === "rpm"
                && target.delivery === "package_repo",
        ),
    );

    await link(main, "Preview").click();
    await main.locator('a[href$="?tab=settings"]').first().click();
    await button(main, "删除频道").click();
    await button(page.getByRole("alertdialog"), "删除频道").click();
    await expect(page.getByText("频道已删除")).toBeVisible();

    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(page).toHaveURL(`${app}/channels`);
    await expect(button(main, "新建频道")).toBeVisible();
    await expect(link(main, "Preview")).toHaveCount(0);
    await page.locator(".admin-flash button").click();

    await page.setViewportSize({ width: 375, height: 800 });
    await button(main, "项目导航").click();
    await link(dialog, "概览").click();
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(app);
    await expect(main.getByRole("heading", { name: "Sample App" })).toBeVisible();
    await expect(main.getByText("3 种语言", { exact: true })).toBeVisible();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(failures, []);
});
