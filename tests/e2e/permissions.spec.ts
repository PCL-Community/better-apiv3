import { expect, test } from "@playwright/test";
import { config } from "dotenv";
import { Client } from "pg";

config({ path: ".env.local", quiet: true });

const ORG_ID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const PROJECT_ID = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const SERVICE_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ANNOUNCEMENT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER_ID = "e2e_user";

async function setRole(role: string): Promise<void> {
    const connectionString = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
    if (!connectionString) {
        throw new Error("TEST_DATABASE_URL or DATABASE_URL is required");
    }
    const client = new Client({ connectionString });
    await client.connect();
    try {
        await client.query(
            "UPDATE organization_members SET role = $1::org_role, disabled_at = NULL WHERE organization_id = $2 AND user_id = $3",
            [role, ORG_ID, USER_ID],
        );
    } finally {
        await client.end();
    }
}

test.describe.configure({ mode: "serial" });

test.afterEach(async () => {
    await setRole("owner");
});

test("viewer is read-only", async ({ page }) => {
    await setRole("viewer");

    await page.goto(`/admin/organizations/${ORG_ID}/projects`);
    await expect(page.getByRole("button", { name: "新建项目" })).toHaveCount(0);

    await page.goto(`/admin/organizations/${ORG_ID}/projects/${PROJECT_ID}/targets`);
    await expect(page.getByRole("heading", { name: "构建目标" })).toBeVisible();

    await page.goto(`/admin/organizations/${ORG_ID}/projects/${PROJECT_ID}/settings`);
    await expect(page.getByLabel("项目名称")).toBeDisabled();
    await page.getByRole("link", { name: "多语言", exact: true }).click();
    await expect(page.getByRole("list", { name: "支持的语言" })).toBeVisible();
    await expect(page.getByRole("button", { name: "保存设置" })).toHaveCount(0);

    await page.goto(`/admin/organizations/${ORG_ID}/projects/${PROJECT_ID}/announcements`);
    await expect(page.getByRole("button", { name: "新建公告" })).toHaveCount(0);

    await page.goto(
        `/admin/organizations/${ORG_ID}/projects/${PROJECT_ID}/announcements/${ANNOUNCEMENT_ID}`,
    );
    await expect(page.getByLabel("标题")).toBeDisabled();
    await expect(page.getByRole("button", { name: "保存", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "发布", exact: true })).toHaveCount(0);

    await page.goto(
        `/admin/organizations/${ORG_ID}/projects/${PROJECT_ID}/lobby/${SERVICE_ID}`,
    );
    await expect(page.getByText("没有查看凭证的权限")).toBeVisible();
    await expect(page.getByRole("button", { name: "创建凭证" })).toHaveCount(0);
});

test("editor can edit drafts but cannot publish or manage credentials", async ({ page }) => {
    await setRole("editor");

    await page.goto(
        `/admin/organizations/${ORG_ID}/projects/${PROJECT_ID}/announcements/${ANNOUNCEMENT_ID}`,
    );
    await expect(page.getByLabel("标题")).toBeEnabled();
    await expect(page.getByRole("button", { name: "保存", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "发布", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "归档公告" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "删除草稿" })).toBeVisible();

    await page.goto(`/admin/organizations/${ORG_ID}/projects/${PROJECT_ID}/settings`);
    await expect(page.getByLabel("项目名称")).toBeEnabled();
    await page.getByRole("link", { name: "多语言", exact: true }).click();
    await expect(page.getByRole("button", { name: /设为默认语言/ })).toHaveCount(0);
    await expect(page.getByLabel("语言代码")).toHaveCount(0);
    await expect(page.getByText("仅维护者和所有者可以修改内容语言。")).toBeVisible();
    await page.goto(`/admin/organizations/${ORG_ID}/projects/${PROJECT_ID}/channels`);
    await expect(page.getByRole("button", { name: "本机授权" })).toHaveCount(0);
    await expect(page.getByRole("columnheader", { name: "自动发布" })).toHaveCount(0);

    await page.goto(
        `/admin/organizations/${ORG_ID}/projects/${PROJECT_ID}/lobby/${SERVICE_ID}`,
    );
    await expect(page.getByText("没有查看凭证的权限")).toBeVisible();
    await expect(page.getByRole("button", { name: "创建凭证" })).toHaveCount(0);
});

test(
    "maintainer can publish and manage credentials but not organization administration",
    async ({ page }) => {
        await setRole("maintainer");

        await page.goto(
            `/admin/organizations/${ORG_ID}/projects/${PROJECT_ID}/announcements/${ANNOUNCEMENT_ID}`,
        );
        await expect(page.getByRole("button", { name: "发布", exact: true })).toBeVisible();
        await expect(page.getByRole("button", { name: "归档公告" })).toBeVisible();
        await expect(page.getByRole("button", { name: "删除草稿" })).toBeVisible();

        await page.goto(`/admin/organizations/${ORG_ID}/projects/${PROJECT_ID}/settings/locales`);
        await expect(page.getByRole("button", { name: /设为默认语言/ }).first()).toBeEnabled();
        await expect(page.getByLabel("语言代码")).toBeEnabled();
        await page.goto(`/admin/organizations/${ORG_ID}/projects/${PROJECT_ID}/channels`);
        await expect(page.getByRole("button", { name: "本机授权" })).toBeVisible();
        await expect(page.getByRole("button", { name: "导出策略" })).toHaveCount(0);
        await expect(page.getByRole("button", { name: "自动发布设置" })).toHaveCount(0);

        await page.goto(
            `/admin/organizations/${ORG_ID}/projects/${PROJECT_ID}/lobby/${SERVICE_ID}`,
        );
        await expect(page.getByRole("button", { name: "创建凭证" })).toBeVisible();
        await expect(page.getByText("没有查看凭证的权限")).toHaveCount(0);

        await page.goto(`/admin/organizations/${ORG_ID}/members`);
        await expect(page.getByRole("button", { name: "添加成员" })).toHaveCount(0);

        await page.goto(`/admin/organizations/${ORG_ID}/settings`);
        await expect(page.getByText("当前角色仅支持查看组织设置")).toBeVisible();
        await expect(page.getByRole("button", { name: "保存设置" })).toHaveCount(0);
    },
);

test("owner can manage organization administration", async ({ page }) => {
    await setRole("owner");

    await page.goto(`/admin/organizations/${ORG_ID}/members`);
    await expect(page.getByRole("button", { name: "添加成员" })).toBeVisible();

    await page.goto(`/admin/organizations/${ORG_ID}/access-rules`);
    await expect(page.getByRole("button", { name: "新建规则" })).toBeVisible();

    await page.goto(`/admin/organizations/${ORG_ID}/settings`);
    await expect(page.getByRole("button", { name: "保存设置" })).toBeVisible();
});
