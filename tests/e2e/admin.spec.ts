import { expect, test } from "@playwright/test";

const ORG_ID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const PROJECT_ID = "ffffffff-ffff-4fff-8fff-ffffffffffff";

test("creates a project from the projects page", async ({ page }) => {
    await page.goto(`/admin/organizations/${ORG_ID}/projects`);

    await expect(page.getByRole("heading", { name: "项目" }).first()).toBeVisible();
    await page.getByRole("button", { name: "新建项目" }).first().click();

    await page.getByLabel("项目名称").fill("E2E New Project");
    await page.getByLabel("slug").fill("e2e-new-project");
    await page.getByRole("dialog").getByRole("button", { name: "创建项目" }).click();

    await expect(page).toHaveURL(new RegExp(`/admin/organizations/${ORG_ID}/projects/[0-9a-f-]+$`));
    await expect(page.getByRole("heading", { name: "E2E New Project" })).toBeVisible();
});

test("creates and publishes an announcement", async ({ page }) => {
    await page.goto(`/admin/organizations/${ORG_ID}/projects/${PROJECT_ID}/announcements`);

    await expect(page.getByRole("heading", { name: "公告" }).first()).toBeVisible();
    await page.getByRole("button", { name: "新建公告" }).click();
    await expect(page).toHaveURL(
        new RegExp(
            `/admin/organizations/${ORG_ID}/projects/${PROJECT_ID}/announcements/[0-9a-f-]+$`,
        ),
    );

    await page.getByLabel("标题").fill("E2E Announcement");
    await page.getByLabel("正文", { exact: true }).fill("Hello from **Playwright**.");
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(page.getByText("公告已保存")).toBeVisible();

    await page.getByRole("button", { name: "发布", exact: true }).first().click();
    await page.getByRole("alertdialog").getByRole("button", { name: "发布", exact: true }).click();
    await expect(page.getByText("公告已发布")).toBeVisible();
    await page.reload();
    await expect(page.getByText("已发布", { exact: true })).toBeVisible();
    await expect(page.getByLabel("标题")).toHaveValue("E2E Announcement");
});

test("opens the imported build targets from the repository settings", async ({ page }) => {
    const base = `/admin/organizations/${ORG_ID}/projects/${PROJECT_ID}`;
    await page.goto(`${base}/settings/repository`);
    await expect(page.getByText("example/app", { exact: true })).toBeVisible();
    await page.getByRole("link", { name: "查看目标" }).click();
    await expect(page).toHaveURL(`${base}/targets`);
    await expect(page.getByRole("heading", { name: "构建目标" })).toBeVisible();
    await expect(page.getByText("portable", { exact: true })).toBeVisible();
});
