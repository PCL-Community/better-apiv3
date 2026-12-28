import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";

test("uses custom project locales when editing announcements", async ({ page }) => {
    const projects = "/admin/organizations/eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee/projects";
    await page.goto(projects);
    await page.getByRole("button", { name: "新建项目" }).first().click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("项目名称").fill("E2E Locales");
    await dialog.getByLabel("slug").fill(`locales-${randomUUID()}`);
    await dialog.getByLabel("语言代码").fill("fr-ca");
    await dialog.getByRole("button", { name: "添加语言" }).click();
    await dialog.getByLabel("默认语言").selectOption("fr-CA");
    await dialog.getByRole("button", { name: "创建项目" }).click();
    await expect(page).toHaveURL(new RegExp(`${projects}/[0-9a-f-]+$`));

    const project = page.url();
    await page.goto(`${project}/settings/locales`);
    const languages = page.getByRole("list", { name: "支持的语言" });
    const rows = languages.getByRole("listitem");
    const defaultLocale = rows.filter({ hasText: "默认语言" });
    await expect(defaultLocale).toContainText("fr-CA");
    await page.getByRole("button", { name: "移除 zh-CN" }).click();
    const remove = page.getByRole("alertdialog", { name: "移除 zh-CN？" });
    await expect(remove).toContainText("如果公告仍有 zh-CN 译文");
    await remove.getByRole("button", { name: "移除", exact: true }).click();
    await expect(rows).toHaveCount(1);
    await page.getByLabel("语言代码").fill("sr-latn-rs");
    await expect(page.getByText(/（sr-Latn-RS）/)).toBeVisible();
    await page.getByLabel("语言代码").press("Enter");
    await page.getByRole("button", { name: "将 sr-Latn-RS 设为默认语言" }).click();
    await expect(defaultLocale).toContainText("sr-Latn-RS");
    await page.getByRole("button", { name: "保存设置" }).click();
    await expect(page.getByText("项目设置已更新")).toBeVisible();

    await page.goto(`${project}/announcements`);
    await page.getByRole("button", { name: "新建公告" }).click();
    const language = page.getByLabel("语言", { exact: true });
    await expect(language).toHaveValue("sr-Latn-RS");
    await expect(language.locator("option")).toHaveCount(2);
    await language.selectOption("fr-CA");
    await expect(language).toHaveValue("fr-CA");
    await page.getByLabel("标题").fill("Annonce");
    await page.getByLabel("正文", { exact: true }).fill("Nouvelle version");
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(page.getByText("所有更改已保存")).toBeVisible();

    await page.goto(`${project}/settings/locales`);
    await page.getByRole("button", { name: "移除 fr-CA" }).click();
    await page.getByRole("dialog").getByRole("link", { name: "Annonce" }).click();
    await expect(language).toHaveValue("fr-CA");
    await page.getByRole("button", { name: "删除译文" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "删除译文" }).click();
    await expect(page.getByText("已删除 fr-CA 译文")).toBeVisible();

    await page.goto(`${project}/settings/locales`);
    await page.getByRole("button", { name: "移除 fr-CA" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "移除", exact: true }).click();
    await page.getByRole("button", { name: "保存设置" }).click();
    await expect(page.getByText("项目设置已更新")).toBeVisible();
    await page.reload();
    await expect(rows).toHaveCount(1);
    await expect(defaultLocale).toContainText("sr-Latn-RS");
});
