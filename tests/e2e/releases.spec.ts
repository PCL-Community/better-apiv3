import { expect, test } from "@playwright/test";

const project =
    "/admin/organizations/eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee/projects/ffffffff-ffff-4fff-8fff-ffffffffffff";
const channel = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

test("edits a localized draft, previews Markdown and resumes from the release list", async ({
    page,
}) => {
    test.setTimeout(90000);
    const list = `${project}/releases?state=draft&q=2.15&channel=${channel}`;
    await page.goto(list);
    await page.getByRole("link", { name: "发布新版本" }).click();
    await expect(page.getByRole("combobox", { name: "发布频道" })).toHaveValue(channel);
    await page.getByLabel("版本号").fill("2.15.8");
    const description = page.getByRole("textbox", { name: "更新描述" });
    const summary = "启动速度更快了。\n\n现在也可以复制更新命令。";
    await description.fill(summary);
    await page.getByRole("button", { name: "预览", exact: true }).click();
    await expect(page.getByText("未填写更新日志，发布时将使用更新描述。")).toBeVisible();
    await expect(page.locator(".markdown-body p")).toHaveText([
        "启动速度更快了。",
        "现在也可以复制更新命令。",
    ]);
    await page.getByRole("button", { name: "编辑", exact: true }).click();
    await page.getByRole("textbox", { name: "更新日志" }).fill("**修复更新**");
    await page.getByRole("button", { name: "预览", exact: true }).click();
    await expect(page.locator(".markdown-body strong")).toHaveText("修复更新");
    await expect(page.getByText("未填写更新日志，发布时将使用更新描述。")).toHaveCount(0);
    await page.getByRole("button", { name: "编辑", exact: true }).click();
    await page.getByLabel("更新日志语言").selectOption("en-US");
    await expect(description).toHaveValue("");
    await page.getByRole("textbox", { name: "更新日志" }).fill("Fix updates");
    await page.getByRole("button", { name: "保存草稿" }).click();
    await expect(page).toHaveURL(/draft=[\da-f-]+/);
    const draftId = new URL(page.url()).searchParams.get("draft");
    const cancel = page.getByText("取消", { exact: true });
    await cancel.click();
    await expect(page).toHaveURL(list);
    await page.getByRole("link", { name: "2.15.8" }).click();
    await expect(description).toHaveValue(summary);
    await expect(page.getByRole("textbox", { name: "更新日志" })).toHaveValue("**修复更新**");
    await page.getByLabel("更新日志语言").selectOption("en-US");
    await expect(description).toHaveValue("");
    await expect(page.getByRole("textbox", { name: "更新日志" })).toHaveValue("Fix updates");
    await page.getByLabel("版本号").fill("2.15.9");
    await page.getByRole("button", { name: "保存草稿" }).click();
    await expect(page.getByText("草稿已保存")).toBeVisible();
    await cancel.click();
    await expect(page).toHaveURL(list);
    await page.goto(project);
    await page.getByRole("link", { name: "2.15.9", exact: true }).click();
    await expect(page).toHaveURL(`${project}/releases/new?draft=${draftId}`);
    await expect(page.getByLabel("版本号")).toHaveValue("2.15.9");
});

test("returns to the draft in one step after declining mobile navigation", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(`${project}/releases/new`);
    const version = page.getByLabel("版本号");
    await version.fill("3.0.0");
    await page.getByRole("button", { name: "项目导航" }).click();
    await page.getByRole("dialog").getByRole("link", { name: "构建目标", exact: true }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "继续编辑" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.getByRole("link", { name: "apiv3", exact: true }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "继续编辑" }).click();
    await expect(version).toHaveValue("3.0.0");
});

test("preserves both versions when another tab saves the draft first", async ({
    page,
    context,
}) => {
    await page.goto(`${project}/releases/new?channel=${channel}`);
    await page.getByLabel("版本号").fill("4.8.0");
    await page.getByRole("button", { name: "保存草稿" }).click();
    await expect(page).toHaveURL(/draft=[\da-f-]+/);
    const original = page.url();
    const other = await context.newPage();
    await other.goto(original);
    await other.getByLabel("版本号").fill("4.8.2");
    await page.getByLabel("版本号").fill("4.8.1");
    const saved = page.waitForResponse(
        (r) => r.request().method() === "POST" && r.url().endsWith("/drafts"),
    );
    await page.getByRole("button", { name: "保存草稿" }).click();
    expect((await saved).status()).toBe(200);
    await other.getByRole("button", { name: "保存草稿" }).click();
    await expect(other.getByLabel("版本号")).toHaveValue("4.8.2");
    await other.getByRole("button", { name: "另存为新草稿" }).click();
    await expect(other).not.toHaveURL(original);
    await other.reload();
    await expect(other.getByLabel("版本号")).toHaveValue("4.8.2");
    await page.reload();
    await expect(page.getByLabel("版本号")).toHaveValue("4.8.1");
});
