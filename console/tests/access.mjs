import { chromium, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import test from "node:test";
import pg from "pg";

const { BASE_URL, APIV3CTL, APIV3_DATABASE_URL } = process.env;

const button = (root, name) => root.getByRole("button", { name, exact: true });
const link = (root, name) => root.getByRole("link", { name, exact: true });

test(
    "Organization owner confirms changes and filters the resulting audit trail",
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

        const page = await browser.newPage({ baseURL: BASE_URL, locale: "zh-CN" });
        page.setDefaultTimeout(7000);

        const errors = [];
        page.on("pageerror", (e) => errors.push(e.message));

        const cdp = await page.context().newCDPSession(page);
        await cdp.send("WebAuthn.enable");

        await cdp.send("WebAuthn.addVirtualAuthenticator", {
            options: {
                protocol: "ctap2",
                transport: "internal",
                hasResidentKey: true,
                hasUserVerification: true,
                isUserVerified: true,
                automaticPresenceSimulation: true,
            },
        });

        await page.goto("/login?destination=/admin/security");
        await page.getByRole("button", { name: /GitHub/ }).click();

        const prompt = page.getByRole("alertdialog");
        const consent = button(prompt, "使用通行密钥确认");
        const dialog = page.getByRole("dialog");

        await button(page, "添加通行密钥").click();
        await dialog.getByLabel("通行密钥名称").fill("Test");

        const code = execFileSync(APIV3CTL, ["enroll", "71"], { encoding: "utf8" }).trim();
        await dialog.getByLabel("一次性设置码").fill(code);
        await button(dialog, "继续").click();
        await expect(page.getByText("Test", { exact: true })).toBeVisible();

        await page.goto(`/admin/organizations/${org.id}/members`);
        await button(page, "添加成员").click();
        await dialog.getByLabel("GitHub 数字 ID").fill("72");
        await dialog.getByRole("combobox").selectOption("editor");
        await button(dialog, "添加成员").click();
        await consent.click();
        await expect(
            page.getByText("librarian", { exact: true }).filter({ visible: true }),
        ).toBeVisible();

        const member = page.getByRole("row").filter({ hasText: "librarian" });
        await expect(member).toContainText("编辑者");

        await button(member, "管理 librarian").click();
        await page.getByRole("menuitem", { name: "禁用成员" }).click();
        await button(prompt, "确认禁用").click();
        await consent.click();
        await expect(member).toContainText("已禁用");

        await button(member, "管理 librarian").click();
        await page.getByRole("menuitem", { name: "恢复成员" }).click();
        await button(prompt, "恢复访问").click();
        await consent.click();
        await expect(member).toContainText("正常");

        await link(page, "登录规则").click();
        await button(page, "新建规则").click();

        await dialog.getByLabel("组织 slug").fill("Sample");
        await dialog.getByLabel("Team slug").fill("QA");
        await button(dialog, "创建规则").click();
        await consent.click();
        await expect(page.getByText("sample/qa", { exact: true })).toBeVisible();

        await button(page, "删除登录规则").click();
        await button(prompt, "删除").click();
        await consent.click();
        await expect(page.getByText("还没有登录规则")).toBeVisible();

        await link(page, "审计日志").click();
        await expect(page.getByText("organization.member_added", { exact: true })).toBeVisible();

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
        await expect(page.getByText("暂无审计日志")).toBeVisible();
        assert.deepEqual(errors, []);
    },
);
