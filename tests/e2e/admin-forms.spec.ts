import { expect, type Locator, test } from "@playwright/test";
import { randomUUID } from "node:crypto";

const orgId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const org = `/admin/organizations/${orgId}`;
const project = `${org}/projects/ffffffff-ffff-4fff-8fff-ffffffffffff`;

async function expectUnobscured(field: Locator) {
    await expect(field).toBeFocused();
    await expect
        .poll(() =>
            field.evaluate((node) => {
                const rect = node.getBoundingClientRect();
                const x = rect.left + rect.width / 2;
                return [rect.top + 2, rect.bottom - 2].every(
                    (y) => document.elementFromPoint(x, y) === node,
                );
            }),
        )
        .toBe(true);
}

test("protects organization edits up to a successful save", async ({ page }) => {
    await page.goto(org);
    await page.getByRole("link", { name: "组织设置" }).click();
    const name = page.getByLabel("组织名称", { exact: true });
    await name.click();
    await name.fill("未保存的组织名称");
    const overview = page.getByRole("link", { name: "概览", exact: true });
    const breadcrumb = page.locator("main nav").getByRole("link", { name: "E2E Organization" });
    for (const link of [overview, breadcrumb]) {
        await link.click();
        await page.getByRole("alertdialog").getByRole("button", { name: "继续编辑" }).click();
        await expect(name).toHaveValue("未保存的组织名称");
    }
    const prompt = page.waitForEvent("dialog");
    const back = page.evaluate(() => window.history.back());
    await (await prompt).dismiss();
    await back;
    await expect(name).toHaveValue("未保存的组织名称");

    await page.route(`**/api/v3/organizations/${orgId}`, (route) =>
        route.fulfill({ json: route.request().postDataJSON() }),
    );
    await page.getByRole("button", { name: "保存设置" }).click();
    await expect(page.getByText("组织名称已更新")).toBeVisible();
    await overview.click();
    await expect(page).toHaveURL(org);
});

test.describe("mobile forms", () => {
    test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

    test("keeps project choices and focuses the invalid slug on submit", async ({ page }) => {
        await page.goto(`${org}/projects`);
        const trigger = page.getByRole("button", { name: "新建项目" }).first();
        await trigger.tap();
        const dialog = page.getByRole("dialog");
        const slug = dialog.getByLabel("slug");
        const nightly = dialog.getByRole("checkbox", { name: /每日构建/ });
        const submit = dialog.getByRole("button", { name: "创建项目" });
        await dialog.getByLabel("项目名称").fill("新项目");
        await slug.fill("bad slug");
        await nightly.check();
        await submit.tap();
        await expectUnobscured(slug);
        await expect(slug).toHaveAccessibleDescription(/小写英文字母/);
        await expect(nightly).toBeChecked();
        await slug.fill("pcl-ce");
        await slug.press("Enter");
        await expect(slug).toHaveAccessibleDescription(/已被占用/);
        await expectUnobscured(slug);
        await page.keyboard.press("Escape");
        await expect(trigger).toBeFocused();
    });

    test("shows the first invalid announcement field after a long scroll", async ({ page }) => {
        await page.goto(`${project}/announcements/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa`);
        const title = page.getByLabel("标题", { exact: true });
        const body = page.getByLabel("正文", { exact: true });
        const save = page.getByRole("button", { name: "保存", exact: true });
        await title.fill("");
        await body.fill("保留这段正文");
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        await save.tap();
        await expectUnobscured(title);
        await expect(title).toHaveAccessibleDescription(/请输入公告标题/);
        await expect(body).toHaveValue("保留这段正文");
        await title.fill("标题已填写");
        await body.fill(" ");
        await save.press("Enter");
        await expectUnobscured(body);
        await expect(body).toHaveAccessibleDescription(/请输入公告正文/);
        await page.setViewportSize({ width: 360, height: 568 });
        await save.tap();
        await expect(body).toBeFocused();
        await expect
            .poll(() =>
                page.getByText("请输入公告正文。").evaluate((message) => {
                    const box = message.getBoundingClientRect();
                    return message.contains(
                        document.elementFromPoint(box.left + 5, box.top + box.height / 2),
                    );
                }),
            )
            .toBe(true);
    });

    test("wraps long project names on channel and repository pages", async ({ page }) => {
        const name = `${"A".repeat(82)}测试项目`;
        await page.goto(`${org}/projects`);
        await page.getByRole("button", { name: "新建项目" }).first().click();
        const dialog = page.getByRole("dialog");
        await dialog.getByLabel("项目名称").fill(name);
        await dialog.getByLabel("slug").fill(`long-${randomUUID()}`);
        await dialog.getByRole("button", { name: "创建项目" }).click();
        await expect(page).toHaveURL(/\/projects\/[0-9a-f-]+$/);
        const path = page.url();
        for (const suffix of ["/channels", "/settings/repository"]) {
            await page.goto(path + suffix);
            await expect(page.getByRole("link", { name, exact: true })).toBeVisible();
            expect(
                await page.evaluate(() => document.documentElement.scrollWidth),
            ).toBeLessThanOrEqual(390);
        }
    });

    test("keeps the device key visible on Tab, Shift+Tab and validation", async ({ page }) => {
        await page.goto(`${project}/channels/dddddddd-dddd-4ddd-8ddd-dddddddddddd?tab=settings`);
        const key = page.getByLabel("添加设备公钥");
        const add = page.getByRole("button", { name: "添加到授权名单" });
        await key.fill("invalid");
        for (const width of [320, 390]) {
            await page.setViewportSize({ width, height: 844 });
            await key.focus();
            await page.keyboard.press("Shift+Tab");
            await key.evaluate((field) => {
                window.scrollBy(0, field.getBoundingClientRect().top - window.innerHeight + 25);
            });
            await page.keyboard.press("Tab");
            await expectUnobscured(key);
            await add.press("Shift+Tab");
            await expectUnobscured(key);
            await add.click();
            await expectUnobscured(key);
            await expect(key).toHaveAccessibleDescription(/请检查设备公钥/);
        }
    });

    test("exposes API docs in one place across the menu breakpoint", async ({ page }) => {
        await page.goto(org);
        const nav = page.getByRole("button", { name: "导航", exact: true });
        await nav.tap();
        await expect(page.getByRole("dialog", { name: "组织导航" })).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(nav).toBeFocused();
        for (const width of [767, 768, 769]) {
            await page.setViewportSize({ width, height: 844 });
            const topbar = page.getByRole("link", { name: "API 文档" });
            const user = page.getByRole("button", { name: "用户菜单" });
            if (width === 767) {
                await user.tap();
            } else {
                await user.press("Enter");
            }
            const item = page.getByRole("menuitem", { name: "API 文档" });
            await expect(page.getByRole("menu")).toBeVisible();
            await expect(width <= 768 ? item : topbar).toHaveAttribute("href", "/admin/docs");
            await expect(width <= 768 ? topbar : item).toBeHidden();
            await page.keyboard.press("Escape");
        }
    });
});
