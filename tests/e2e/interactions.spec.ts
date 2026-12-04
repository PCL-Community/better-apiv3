import { expect, test } from "@playwright/test";

const ORG_ID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const PROJECT_ID = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const ANNOUNCEMENT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SERVICE_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

test("publishes without an explicit save first, using the latest content", async ({ page }) => {
    await page.goto(`/admin/organizations/${ORG_ID}/projects/${PROJECT_ID}/announcements`);
    await page.getByRole("button", { name: "新建公告" }).click();
    await expect(page).toHaveURL(
        new RegExp(`/admin/organizations/${ORG_ID}/projects/${PROJECT_ID}/announcements/[0-9a-f-]+$`),
    );

    await page.getByLabel("标题").fill("E2E 直接发布");
    await page.getByLabel("正文", { exact: true }).fill("发布前自动保存的内容。");
    await page.getByRole("button", { name: "发布", exact: true }).click();

    await page.getByRole("alertdialog").getByRole("button", { name: "发布", exact: true }).click();
    await expect(page.getByText("公告已发布")).toBeVisible();

    await page.reload();
    await expect(page.getByLabel("标题")).toHaveValue("E2E 直接发布");
    await expect(page.getByLabel("正文", { exact: true })).toHaveValue("发布前自动保存的内容。");
});

test("protects unsaved translations when switching language", async ({ page }) => {
    await page.goto(
        `/admin/organizations/${ORG_ID}/projects/${PROJECT_ID}/announcements/${ANNOUNCEMENT_ID}`,
    );

    await page.getByLabel("标题").fill("未保存的语言修改");
    await page.getByLabel("语言", { exact: true }).selectOption("en-US");
    await expect(page.getByRole("dialog", { name: "切换语言" })).toBeVisible();
    await page.getByRole("dialog").getByRole("button", { name: "继续编辑" }).click();
    await expect(page.getByLabel("标题")).toHaveValue("未保存的语言修改");

    await page.getByLabel("语言", { exact: true }).selectOption("en-US");
    await page.getByRole("dialog").getByRole("button", { name: "放弃修改" }).click();
    await expect(page.getByLabel("语言", { exact: true })).toHaveValue("en-US");
});

test("protects unsaved content when navigating away", async ({ page }) => {
    await page.goto(
        `/admin/organizations/${ORG_ID}/projects/${PROJECT_ID}/announcements/${ANNOUNCEMENT_ID}`,
    );

    await page.getByLabel("标题").fill("未保存的导航修改");
    await page.getByRole("link", { name: "公告", exact: true }).first().click();
    await expect(page.getByRole("dialog", { name: "未保存的修改" })).toBeVisible();
    await page.getByRole("dialog").getByRole("button", { name: "继续编辑" }).click();
    await expect(page).toHaveURL(
        new RegExp(`/announcements/${ANNOUNCEMENT_ID}$`),
    );
});

test("creates a lobby credential and shows the token once", async ({ page }) => {
    await page.goto(
        `/admin/organizations/${ORG_ID}/projects/${PROJECT_ID}/lobby/${SERVICE_ID}`,
    );

    await page.getByRole("button", { name: "创建凭证" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "创建", exact: true }).click();

    await expect(page.getByText("新凭证只显示一次")).toBeVisible();
    await expect(page.locator("code").filter({ hasText: "lobby_" })).toBeVisible();
    await page.getByRole("button", { name: "复制" }).click();
    await expect(page.getByText("凭证已复制")).toBeVisible();
    const tokenBanner = page.getByRole("region", { name: "新凭证只显示一次" });
    await tokenBanner.getByRole("button", { name: "Dismiss banner" }).click();
    await expect(tokenBanner).toHaveCount(0);
});

test("returns to all organizations from the organization switcher", async ({ page }) => {
    await page.goto(`/admin/organizations/${ORG_ID}`);
    await page.getByRole("button", { name: "切换组织" }).click();
    await page.getByRole("menuitem", { name: /所有组织/ }).click();
    await expect(page).toHaveURL(/\/admin$/);
    await expect(page.getByRole("button", { name: "切换组织" })).toHaveText(/所有组织/);
});

test("opens the mobile project navigation", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/admin/organizations/${ORG_ID}/projects/${PROJECT_ID}`);

    await page.getByRole("button", { name: "项目导航" }).click();
    await expect(page.getByRole("dialog", { name: "项目导航" })).toBeVisible();
    await page.getByRole("dialog").getByRole("link", { name: "目标", exact: true }).click();
    await expect(page).toHaveURL(
        new RegExp(`/projects/${PROJECT_ID}/targets$`),
    );
});

test("opens the mobile organization navigation", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/admin/organizations/${ORG_ID}`);

    await page.getByRole("button", { name: "导航" }).click();
    await expect(page.getByRole("dialog", { name: "组织导航" })).toBeVisible();
    await page.getByRole("dialog").getByRole("link", { name: "成员", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/organizations/${ORG_ID}/members$`));
});
