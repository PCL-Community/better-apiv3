import { BASE_URL, APIV3_DATABASE_URL, button, link } from "./fixture.ts";
import { chromium, expect } from "@playwright/test";
import assert from "node:assert/strict";
import test from "node:test";
import pg from "pg";

test(
    "Announcements edited in the console reach the public API only after review and publication",
    {
        skip:
            !(BASE_URL && APIV3_DATABASE_URL)
            && "run APIV3_BROWSER_TEST=announcements cargo test --lib console::tests::browser -- --ignored",
    },
    async (t) => {
        assert.match(BASE_URL, /^http:\/\/localhost:\d+$/);
        assert.match(new URL(APIV3_DATABASE_URL).searchParams.get("options") ?? "", /search_path=/);

        const db = new pg.Client({ connectionString: APIV3_DATABASE_URL });
        await db.connect();
        t.after(() => db.end());

        const {
            rows: [project],
        } = await db.query(
            "UPDATE projects SET locales=ARRAY['en-US','zh-CN'] WHERE slug='desktop' RETURNING id,organization_id",
        );
        const list = `/admin/organizations/${project.organization_id}/projects/${project.id}/announcements`;

        const browser = await chromium.launch({
            executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH,
        });
        t.after(() => browser.close());

        const context = await browser.newContext({ baseURL: BASE_URL, locale: "zh-CN" });
        const page = await context.newPage();
        page.setDefaultTimeout(7000);

        const errors: string[] = [];
        page.on("pageerror", (e) => errors.push(e.message));

        async function read(packageFormat = "rpm") {
            const result = await page.request.get(
                `/v3/lab/desktop/announcements?locale=zh-CN&platform=linux&package=${packageFormat}`,
            );
            assert.equal(result.status(), 200);

            return (await result.json()).items;
        }

        await page.goto(`/login?destination=${encodeURIComponent(list)}`);
        await page.getByRole("button", { name: /GitHub/ }).click();
        await button(page, "新建公告").click();
        const title = page.getByLabel("标题", { exact: true });
        const body = page.getByLabel("正文", { exact: true });
        const confirm = page.getByRole("alertdialog");
        await expect(title).toBeEditable();

        const draft = page.url();
        await title.fill("Local unsaved changes");
        await button(page, "保存").click();
        await expect(page.getByText("请输入公告正文。")).toBeVisible();
        await button(page, "切换界面语言").click();
        await page.getByRole("menuitemradio", { name: /English/ }).click();
        await expect(page.getByText("Enter the announcement body.")).toBeVisible();
        await button(page, "Switch interface language").click();
        await page.getByRole("menuitemradio", { name: /简体中文/ }).click();
        await expect(page.getByText("请输入公告正文。")).toBeVisible();
        await page.goBack();
        await button(page.getByRole("dialog"), "继续编辑").click();
        await expect(page).toHaveURL(draft);
        await expect(title).toHaveValue("Local unsaved changes");

        const leaving = page.waitForEvent("dialog");
        await page.close({ runBeforeUnload: true });
        const warning = await leaving;
        assert.equal(warning.type(), "beforeunload");
        await warning.dismiss();
        await expect(title).toHaveValue("Local unsaved changes");

        await link(page, "公告").first().click();
        await button(page.getByRole("dialog"), "放弃并离开").click();
        await expect(page).toHaveURL(BASE_URL + list);

        await page.goto(draft);
        await expect(title).toHaveValue("");

        const other = await page.context().newPage();
        await other.goto(draft);
        await other.getByLabel("标题", { exact: true }).fill("Concurrent draft");
        await other.getByLabel("正文", { exact: true }).fill("Unpublished text");
        await title.fill("Scheduled maintenance");
        await body.fill("**Service notice**\n\n[More](https://example.com/notice)");
        await button(page, "预览").click();
        await expect(page.locator(".gh-md-preview-pane strong")).toHaveText("Service notice");
        await expect(link(page, "More")).toHaveAttribute("rel", /noopener/);

        await button(page, "编写").click();
        await button(page, "添加操作按钮").click();
        await page.getByLabel("第 1 个按钮的文案").fill("More information");
        await page.getByLabel("第 1 个按钮的链接").fill("https://example.com/notice");
        await page.getByRole("button", { name: "安装包范围", exact: true }).click();
        await page.getByRole("menuitemcheckbox", { name: "rpm", exact: true }).click();
        await page.keyboard.press("Escape");
        await button(page, "保存").click();
        await expect(page.getByText("所有更改已保存")).toBeVisible();
        assert.deepEqual(await read(), []);

        await button(other, "保存").click();
        await expect(other.getByText(/公告已被其他人修改/)).toBeVisible();
        await expect(other.getByLabel("标题", { exact: true })).toHaveValue("Concurrent draft");

        await other.close();
        await page.getByRole("button", { name: "语言", exact: true }).click();
        await page.getByRole("menuitemradio", { name: /中文（中国）/ }).click();
        await button(page, "从默认语言复制").click();
        await expect(title).toHaveValue("Scheduled maintenance");

        await title.fill("服务维护");
        await body.fill("请查阅维护安排");
        await button(page, "发布").click();
        await expect(confirm).toContainText("1 / 2");

        await button(confirm, "发布").click();
        await expect(page.getByText("公告已发布", { exact: true })).toBeVisible();

        const [source] = await read();
        assert.equal(source.title, "Scheduled maintenance");
        assert.equal(source.fallbackUsed, true);

        assert.deepEqual(source.availableLocales, ["en-US"]);
        assert.equal(source.actions[0].url, "https://example.com/notice");
        assert.deepEqual(await read("deb"), []);

        const reviewedToggle = page.getByRole("button", {
            name: "标记当前译文已审阅",
            exact: true,
        });
        await reviewedToggle.click();
        await expect(reviewedToggle).toHaveAttribute("aria-pressed", "true");
        await button(page, "保存").click();
        await expect(page.getByText("所有更改已保存")).toBeVisible();

        const [translation] = await read();
        assert.equal(translation.title, "服务维护");
        assert.equal(translation.bodyMarkdown, "请查阅维护安排");
        assert.equal(translation.fallbackUsed, false);

        await page.goto(`${list}?state=published`);
        await page.getByLabel("搜索标题").fill("服务维护");
        await expect(page).toHaveURL(
            `${BASE_URL + list}?state=published&search=${encodeURIComponent("服务维护")}`,
        );

        await page.reload();
        await expect(page.getByLabel("搜索标题")).toHaveValue("服务维护");
        await expect(link(page, "Scheduled maintenance")).toBeVisible();

        await link(page, "Scheduled maintenance").click();
        await button(page, "归档公告").click();
        await button(confirm, "归档").click();
        await expect(page.getByText("公告已归档", { exact: true })).toBeVisible();
        assert.deepEqual(await read(), []);

        await page.goto(list);
        await button(page, "新建公告").click();
        await button(page, "删除草稿").click();
        await button(confirm, "删除").click();
        await expect(page).toHaveURL(BASE_URL + list);

        await page.setViewportSize({ width: 375, height: 800 });
        await expect(page.getByTestId("admin-table-cards")).toBeVisible();
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

        await db.query(
            "UPDATE memberships SET role='viewer' WHERE identity_id=(SELECT id FROM identities WHERE github_id=71)",
        );

        await page.reload();
        await expect(link(page, "Scheduled maintenance")).toBeVisible();
        await expect(button(page, "新建公告")).toHaveCount(0);

        await link(page, "Scheduled maintenance").click();
        await expect(title).toBeDisabled();
        await expect(button(page, "保存")).toHaveCount(0);
        await expect(button(page, "发布")).toHaveCount(0);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await db.query(
            `WITH drafts AS (
                INSERT INTO announcements(project_id, updated_at)
                SELECT $1, now() - make_interval(secs=>n) FROM generate_series(1,102) n
                RETURNING id, updated_at
            ), numbered AS (
                SELECT id, row_number() OVER (ORDER BY updated_at DESC) n FROM drafts
            )
            INSERT INTO announcement_translations(announcement_id,locale,title,body_markdown)
                SELECT id,'en-US','Notice '||n,'Document body' FROM numbered
            UNION ALL
                SELECT id,'zh-CN','跨页检索','Translated' FROM numbered WHERE n=102
            UNION ALL
                SELECT id,'de-DE','Inactive locale','Translation' FROM numbered WHERE n=102`,
            [project.id],
        );
        const reads: URL[] = [];
        page.on("request", (request) => {
            const url = new URL(request.url());
            if (url.pathname === `/control/projects/${project.id}/announcements`) {
                reads.push(url);
            }
        });
        await page.goto(`${list}?state=draft`);
        await expect(link(page, "Notice 50")).toBeVisible();
        await expect(link(page, "Notice 51")).toHaveCount(0);
        assert.equal(reads.length, 1);
        await link(page, "下一页").click();
        await expect(link(page, "Notice 51")).toBeVisible();
        assert.equal(reads.length, 2);
        assert.ok(reads[1].searchParams.has("cursor"));

        const search = page.getByLabel("搜索标题");
        await search.dispatchEvent("compositionstart");
        await search.fill("kua");
        await page.waitForTimeout(350);
        assert.equal(reads.length, 2);
        await search.fill("跨页检索");
        await search.dispatchEvent("compositionend", { data: "跨页检索" });
        await expect(link(page, "Notice 102")).toBeVisible();
        assert.equal(reads.length, 3);
        assert.equal(reads[2].searchParams.has("cursor"), false);
        await expect(page.getByText("2 / 2", { exact: true })).toBeVisible();
        await search.fill("Inactive locale");
        await expect(link(page, "Notice 102")).toHaveCount(0);
        await search.fill("Document body");
        await expect(page).toHaveURL((url) => url.searchParams.get("search") === "Document body");
        await expect(link(page, "Notice 1")).toHaveCount(0);

        await page.goto(list);
        await expect(link(page, "Notice 1")).toBeVisible();
        const gate = Promise.withResolvers<void>();
        await page.route(
            "**/control/projects/*/announcements?*",
            async (route) => {
                await gate.promise;
                await route.continue();
            },
            { times: 1 },
        );
        try {
            const pending = page.waitForRequest(
                (req) =>
                    new URL(req.url()).pathname.endsWith("/announcements")
                    && new URL(req.url()).searchParams.get("state") === "draft",
            );
            await button(page, "草稿").click();
            await pending;
            await expect(
                page.locator('[aria-busy="true"][inert]').filter({ hasText: "Notice 1" }),
            ).toHaveCount(1);
            const stale = link(page, "Notice 1");
            await stale.scrollIntoViewIfNeeded();
            const box = await stale.boundingBox();
            assert.ok(box);
            await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
            await search.focus();
            await page.keyboard.press("Tab");
            await expect(stale).not.toBeFocused();
            await expect(page).toHaveURL(`${list}?state=draft`);
            await expect(search).toBeEnabled();
        } finally {
            gate.resolve();
        }
        await expect(
            page.locator('[aria-busy="true"]').filter({ hasText: "Notice 1" }),
        ).toHaveCount(0);
        await expect(link(page, "Notice 1")).toBeVisible();
        assert.deepEqual(errors, []);
    },
);
