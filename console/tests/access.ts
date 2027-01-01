import { BASE_URL, APIV3_DATABASE_URL, APIV3CTL, button, link } from "./fixture.ts";
import type { Page, Route } from "@playwright/test";
import { chromium, expect } from "@playwright/test";
import assert from "node:assert/strict";
import test from "node:test";
import pg from "pg";
import { enrollTestPasskey } from "./passkeys.ts";

async function exitSudo(page: Page) {
    await button(page, "用户菜单").click();
    const exit = page.getByRole("menuitem", { name: /退出 Sudo 模式/ });
    await expect(exit).toContainText(/剩余 \d+:\d{2}/);
    await exit.click();
    await expect(page.getByText("已退出当前组织的 Sudo 模式。")).toBeVisible();
}

test(
    "Owner reuses sudo across tabs, exits before another sensitive change and filters the audit trail",
    {
        skip:
            !(BASE_URL && APIV3CTL)
            && "run APIV3_BROWSER_TEST=access cargo test --lib console::tests::browser -- --ignored",
    },
    async (t) => {
        assert.match(BASE_URL, /^http:\/\/localhost:\d+$/);
        assert.match(new URL(APIV3_DATABASE_URL).searchParams.get("options") ?? "", /search_path=/);

        const db = new pg.Client({ connectionString: APIV3_DATABASE_URL });
        await db.connect();
        t.after(() => db.end());

        await db.query("INSERT INTO identities(github_id,login) VALUES(72,'librarian')");
        const {
            rows: [org],
        } = await db.query("SELECT id FROM organizations WHERE slug='lab'");

        const browser = await chromium.launch({
            executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH,
        });
        t.after(() => browser.close());

        const context = await browser.newContext({ baseURL: BASE_URL, locale: "zh-CN" });
        context.setDefaultTimeout(7000);
        const page = await context.newPage();

        const errors: string[] = [];
        context.on("weberror", (event) => errors.push(event.error().message));

        await page.goto("/login");
        await page.getByRole("button", { name: /GitHub/ }).click();
        await expect(link(page.getByRole("main"), "Test organization")).toBeVisible();
        await enrollTestPasskey(page, "zh-CN");

        const prompt = page.getByRole("alertdialog");
        const sudo = page.getByRole("alertdialog", { name: "验证身份并进入 Sudo 模式" });
        const consent = button(sudo, "使用通行密钥确认");
        const dialog = page.getByRole("dialog");

        const addMember = async () => {
            await button(page, "添加成员").click();
            await dialog.getByLabel("GitHub 数字 ID").fill("72");
            await dialog.getByRole("combobox").selectOption("editor");
            await button(dialog, "添加成员").click();
        };
        const {
            rows: [second],
        } = await db.query(`
            WITH org AS (INSERT INTO organizations(slug,name) VALUES ('second','Second organization') RETURNING id)
            INSERT INTO memberships(organization_id, identity_id, role)
            SELECT org.id, i.id, 'owner' FROM org CROSS JOIN identities i WHERE i.github_id = 71
            RETURNING organization_id AS id`);
        await page.goto(`/admin/organizations/${second.id}`);
        await button(page, "切换组织").click();
        const switching = Promise.withResolvers<void>();
        await page.route(
            "**/control/me",
            async (route) => {
                await switching.promise;
                await route.continue();
            },
            { times: 1 },
        );
        try {
            await page.getByRole("menuitem", { name: /Test organization/ }).click();
            await expect(page).toHaveURL(`${BASE_URL}/admin/organizations/${org.id}`);
            await expect(page.locator(".admin-sidebar")).toHaveJSProperty("inert", true);
        } finally {
            switching.resolve();
        }
        await expect(button(page, "切换组织")).toContainText("Test organization");
        await link(page, "成员").click();
        await addMember();
        await expect(sudo).toContainText("Test organization");
        await expect(sudo).toContainText("7 分钟");
        await page.goBack();
        await expect(sudo).toHaveCount(0);
        await page.goBack();
        await expect(button(page, "切换组织")).toContainText("Second organization");
        await expect(prompt).toHaveCount(0);
        const pending = await db.query(
            "SELECT 1 FROM memberships m JOIN identities i ON m.identity_id=i.id WHERE i.github_id=72",
        );
        assert.equal(pending.rowCount, 0);

        await page.goto(`/admin/organizations/${org.id}/members`);
        await addMember();
        await consent.click();
        await expect(
            page.getByText("librarian", { exact: true }).filter({ visible: true }),
        ).toBeVisible();

        const member = page.getByRole("row").filter({ hasText: "librarian" });
        await expect(member).toContainText("编辑者");

        await button(member, "管理 librarian").click();
        await page.getByRole("menuitem", { name: "禁用成员" }).click();
        await button(prompt, "确认禁用").click();
        await expect(member).toContainText("已禁用");

        await addMember();
        await expect(dialog).toContainText("此账号已是组织成员");
        await expect(prompt).toHaveCount(0);
        await button(dialog, "取消").click();
        await expect(member).toContainText("已禁用");

        const other = await context.newPage();
        await other.goto(page.url());
        const otherMember = other.getByRole("row").filter({ hasText: "librarian" });
        await button(otherMember, "管理 librarian").click();
        await other.getByRole("menuitem", { name: "恢复成员" }).click();
        await button(other.getByRole("alertdialog"), "恢复访问").click();
        await expect(otherMember).toContainText("正常");
        const statusUrl = `**/organizations/${org.id}/sudo`;
        const unavailable = (route: Route) =>
            route.fulfill({ status: 503, json: { code: "UNAVAILABLE" } });
        await other.route(statusUrl, unavailable);
        await button(other, "用户菜单").click();
        const exit = other.getByRole("menuitem", { name: /退出 Sudo 模式/ });
        await expect(other.getByText("暂时无法获取 Sudo 状态。")).toBeVisible();
        await expect(exit).toBeVisible();
        await other.unroute(statusUrl, unavailable);
        await other.getByRole("menuitem", { name: /重新查询 Sudo 状态/ }).click();
        await expect(exit).toContainText(/剩余 (?:7:00|6:\d{2})/);
        await exit.click();
        await expect(other.getByText("已退出当前组织的 Sudo 模式。")).toBeVisible();
        await other.close();
        await page.bringToFront();

        await link(page, "登录规则").click();
        await button(page, "新建规则").click();

        await dialog.getByLabel("组织 slug").fill("Sample");
        await dialog.getByLabel("Team slug").fill("QA");
        await button(dialog, "创建规则").click();
        await consent.click();
        await expect(page.getByText("sample/qa", { exact: true })).toBeVisible();

        await exitSudo(page);
        await button(page, "删除登录规则").click();
        await button(prompt, "删除").click();
        await expect(page.getByText("还没有登录规则")).toBeVisible();

        await link(page, "审计日志").click();
        await expect(page.getByText("organization.member_added", { exact: true })).toBeVisible();

        await db.query(
            "INSERT INTO audit_events(organization_id,action) SELECT $1,'project.updated' FROM generate_series(1,53)",
            [org.id],
        );
        await page.getByLabel("按动作筛选").fill("project.updated");
        await button(page, "筛选").click();
        const filtered = page.getByText("project.updated", { exact: true });
        await expect(filtered).toHaveCount(50);
        await button(page, "加载更多").click();
        await expect(filtered).toHaveCount(53);
        await expect(button(page, "加载更多")).toHaveCount(0);

        await page.getByLabel("按动作筛选").fill("organization.access_rule_created");
        await button(page, "筛选").click();
        await expect(page.getByText("organization.member_added", { exact: true })).toHaveCount(0);
        await expect(
            page.getByText("organization.access_rule_created", { exact: true }),
        ).toBeVisible();

        await page.setViewportSize({ width: 375, height: 820 });
        await expect(page.getByTestId("admin-table-cards")).toBeVisible();
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

        await db.query(
            "UPDATE memberships SET role='viewer' WHERE identity_id=(SELECT id FROM identities WHERE github_id=71)",
        );

        await page.goto(`/admin/organizations/${org.id}/members`);
        await expect(
            page.getByText("librarian", { exact: true }).filter({ visible: true }),
        ).toBeVisible();
        await expect(link(page, "登录规则")).toHaveCount(0);
        await expect(button(page, "添加成员")).toHaveCount(0);
        await expect(button(page, "管理 librarian")).toHaveCount(0);

        await page.goto(`/admin/organizations/${org.id}/audit`);
        await expect(page.getByText("project.updated", { exact: true }).first()).toBeVisible();
        await page.getByLabel("按动作筛选").fill("organization.member_added");
        await button(page, "筛选").click();
        await expect(page.getByText("暂无审计日志")).toBeVisible();
        assert.deepEqual(errors, []);
    },
);
