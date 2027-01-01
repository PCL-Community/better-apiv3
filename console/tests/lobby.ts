import { BASE_URL, APIV3_DATABASE_URL, button, link } from "./fixture.ts";
import { chromium, expect } from "@playwright/test";
import assert from "node:assert/strict";
import test from "node:test";

test("Lobby settings and heartbeats reach the public API", async (t) => {
    assert.match(BASE_URL, /^http:\/\/localhost:\d+$/);
    assert.match(
        new URL(APIV3_DATABASE_URL).searchParams.get("options") ?? "",
        /search_path=auth_/,
    );

    const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH });
    t.after(() => browser.close());

    const page = await browser.newPage({ baseURL: BASE_URL, locale: "zh-CN" });
    page.setDefaultTimeout(7000);

    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));

    await page.goto("/login");
    await page.getByRole("button", { name: /GitHub/ }).click();
    const main = page.getByRole("main");
    await link(main, "Test organization").click();
    await link(main, "Desktop").click();
    await page.locator('a[href$="/lobby"]').first().click();
    await expect(main.getByText("还没有大厅服务")).toBeVisible();

    const dialog = page.getByRole("dialog");
    const confirm = page.getByRole("alertdialog");
    await button(main, "添加服务").click();
    await dialog.getByLabel("服务标识").fill("auth");
    await dialog.getByLabel("显示名称").fill("登录服务");
    const threshold = dialog.getByLabel("离线判定阈值");
    await threshold.fill("1");
    await expect(button(dialog, "添加服务")).toBeDisabled();

    await threshold.fill("30");
    await button(dialog, "添加服务").click();
    await link(main, "登录服务").click();

    await expect(main.getByRole("heading", { level: 1 })).toContainText("登录服务");

    await main.locator("details summary").click();
    const heartbeatURL = "/v3/lab/desktop/lobby/services/auth/heartbeat";
    await expect(main.locator("details")).toContainText(`${BASE_URL + heartbeatURL} 15 `);

    await button(main, "创建凭证").click();
    await button(dialog, "创建").click();
    await expect(main.getByText("新凭证只显示一次")).toBeVisible();

    const token = await main
        .locator("code")
        .filter({ hasText: /^lobby_[\w-]+$/ })
        .textContent();
    assert.ok(token);
    await expect(main.getByText(`${token.slice(0, 12)}…`, { exact: true })).toBeVisible();
    await expect(main.getByText("有效", { exact: true })).toBeVisible();

    const heartbeat = () =>
        page.request.post(heartbeatURL, {
            data: { status: "operational" },
            headers: { authorization: `Bearer ${token}` },
        });

    const status = async () => {
        const reply = await page.request.get("/v3/lab/desktop/lobby/status");
        assert.equal(reply.status(), 200);

        return reply.json();
    };

    assert.equal((await heartbeat()).status(), 200);
    assert.equal((await status()).status, "operational");

    await page.clock.install();
    await page.reload();
    await expect(main.getByText("正常", { exact: true })).toBeVisible();
    await expect(main.getByText(`${token.slice(0, 12)}…`, { exact: true })).toBeVisible();
    assert.ok(!(await main.innerText()).includes(token));

    let statusReads = 0;
    let credentialReads = 0;
    page.on("request", (request) => {
        const path = new URL(request.url()).pathname;
        if (request.method() !== "GET") {
            return;
        }
        if (path.endsWith("/lobby")) {
            statusReads++;
        }
        if (path.endsWith("/credentials")) {
            credentialReads++;
        }
    });

    await page.evaluate(() => {
        Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
        document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
    });
    await page.clock.fastForward(48000);
    assert.equal(statusReads, 0);

    const resumed = page.waitForResponse("**/control/projects/*/lobby");
    await page.evaluate(() => {
        Reflect.deleteProperty(document, "visibilityState");
        document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
    });
    await (await resumed).finished();
    await expect.poll(() => statusReads).toBe(1);
    await page.clock.runFor(16000);
    await expect.poll(() => statusReads).toBe(2);
    assert.equal(credentialReads, 0);

    await page.setViewportSize({ width: 375, height: 812 });
    await expect(main.getByTestId("admin-table-cards")).toBeVisible();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

    await button(main, "撤销凭证").click();
    await button(confirm, "撤销").click();
    await expect(main.getByText("已撤销", { exact: true })).toBeVisible();
    assert.equal((await heartbeat()).status(), 401);

    await main.locator(`a[href$="/lobby"]:visible`).first().click();
    await expect(main.getByTestId("admin-table-cards")).toBeVisible();

    await main.getByLabel("维护 登录服务").click();
    await expect(page.getByText("维护状态已更新")).toBeVisible();
    assert.equal((await status()).status, "maintenance");

    await button(main, "删除服务").click();
    await button(confirm, "删除").click();
    await expect(main.getByText("还没有大厅服务")).toBeVisible();
    assert.deepEqual((await status()).services, []);
    assert.deepEqual(errors, []);
});
