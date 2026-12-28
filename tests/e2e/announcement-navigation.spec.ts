import { expect, type Page, test } from "@playwright/test";

const org = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const project = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const list = `/admin/organizations/${org}/projects/${project}/announcements`;

async function createDraft(page: Page) {
    await page.goto(list);
    await page.getByRole("button", { name: "新建公告" }).click();
    await expect(page.getByLabel("标题")).toBeEditable();
    return page.url();
}

test("keeps an empty announcement draft through reload and discarding local edits", async ({
    page,
}) => {
    const draft = await createDraft(page);
    await page.reload();
    await page.getByLabel("标题").fill("不应该自动保存的标题");
    await page.getByRole("link", { name: "公告", exact: true }).first().click();
    await page.getByRole("dialog").getByRole("button", { name: "放弃并离开" }).click();
    await expect(page).toHaveURL(list);
    await page.goto(draft);
    await expect(page.getByLabel("标题")).toHaveValue("");
    await page.getByRole("button", { name: "删除草稿" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "删除", exact: true }).click();
    await expect(page).toHaveURL(list);
});

test("returns to the announcement list with one Back after multiple saves", async ({ page }) => {
    const draft = await createDraft(page);
    await page.getByLabel("正文", { exact: true }).fill("编辑公告内容");
    for (const title of ["保存草稿", "再次保存草稿"]) {
        await page.getByLabel("标题").fill(title);
        await page.getByRole("button", { name: "保存", exact: true }).click();
        await expect(page.getByText("所有更改已保存")).toBeVisible();
    }
    await page.goBack();
    await expect(page).toHaveURL(list);
    await expect(page.getByRole("link", { name: "再次保存草稿", exact: true })).toHaveAttribute(
        "href",
        new URL(draft).pathname,
    );
});

test("can continue editing or save and leave on a same-document Back", async ({ page }) => {
    const draft = await createDraft(page);
    const title = page.getByLabel("标题");
    const dialog = page.getByRole("dialog", { name: "未保存的修改" });
    await title.fill("后退前保存");
    await page.getByLabel("正文", { exact: true }).fill("保留我的修改");
    await page.evaluate(() => window.history.back());
    await dialog.getByRole("button", { name: "继续编辑" }).click();
    await expect(page).toHaveURL(draft);
    await expect(title).toHaveValue("后退前保存");
    await page.evaluate(() => window.history.back());
    await dialog.getByRole("button", { name: "保存并离开" }).click();
    await expect(page).toHaveURL(list);
    await page.goto(draft);
    await expect(title).toHaveValue("后退前保存");
});

test("returns to an edited announcement after declining mobile navigation or the home link", async ({
    page,
}) => {
    await page.setViewportSize({ width: 375, height: 812 });
    const draft = await createDraft(page);
    const title = page.getByLabel("标题");
    await title.fill("在当前页面继续编辑");
    await page.getByRole("button", { name: "项目导航" }).click();
    await page.getByRole("dialog").getByRole("link", { name: "构建目标", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "未保存的修改" });
    await dialog.getByRole("button", { name: "继续编辑" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.getByRole("link", { name: "apiv3", exact: true }).click();
    await dialog.getByRole("button", { name: "继续编辑" }).click();
    await expect(page).toHaveURL(draft);
    await expect(title).toHaveValue("在当前页面继续编辑");
});
