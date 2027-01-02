// Isolated UI regression test. Requires the console Vite dev server (no backend).
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium, expect } from "@playwright/test";

const baseURL = process.env.CONSOLE_TEST_URL ?? "http://localhost:3400";

test("configurable FilterBar isolates drafts, completion, validation, IME and applied values", async () => {
    const browser = await chromium.launch({
        executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH ?? "/opt/google/chrome/chrome",
        args: ["--no-sandbox"],
    });
    try {
        const page = await browser.newPage();
        const errors: string[] = [];
        page.on("pageerror", (error) => {
            errors.push(error.message);
            console.error(error.message);
        });
        await page.route("**/__filter-bar-test", (route) =>
            route.fulfill({
                contentType: "text/html",
                body: '<html><head></head><body><div id="root"></div></body></html>',
            }),
        );
        await page.goto(`${baseURL}/__filter-bar-test`);
        await page.addScriptTag({
            type: "module",
            content: `
            import RefreshRuntime from '/@react-refresh';
            RefreshRuntime.injectIntoGlobalHook(window);
            window.$RefreshReg$ = () => {};
            window.$RefreshSig$ = () => (type) => type;
            window.__vite_plugin_react_preamble_installed__ = true;
        `,
        });
        await expect
            .poll(() =>
                page.evaluate(() =>
                    Boolean(
                        (window as unknown as Record<string, unknown>)
                            .__vite_plugin_react_preamble_installed__,
                    ),
                ),
            )
            .toBe(true);
        await page.addScriptTag({ type: "module", url: `${baseURL}/tests/filter-bar-fixture.tsx` });
        const input = page.getByRole("combobox", { name: "Search fixtures" });
        const submit = page.getByRole("button", { name: "Search fixtures", exact: true });
        const count = page.getByTestId("count");
        await expect(input).toBeVisible();
        await expect(page.getByRole("button", { name: "Clear filters" })).toHaveCount(0);
        await input.fill("sta");
        await expect(page.getByRole("option", { name: "state: Status" })).toBeVisible();
        await input.press("Enter");
        await expect(input).toHaveValue("state:");
        await expect(page.getByRole("option")).toHaveCount(2);
        await input.fill("state:pub");
        await expect(page.getByRole("option")).toHaveCount(1);
        await input.press("Enter");
        await expect(input).toHaveValue("state:published ");
        await expect(count).toHaveText("0");
        await input.press("Enter");
        await expect(count).toHaveText("1");
        await expect(page.getByTestId("values")).toContainText('"state":"published"');
        await input.fill("state:invalid");
        await expect(page.getByRole("alert")).toHaveCount(0);
        await submit.click();
        await expect(page.getByRole("alert")).toContainText("1 issue");
        await expect(count).toHaveText("1");
        await expect(page.getByTestId("values")).toContainText('"state":"published"');
        const warning = await page
            .getByRole("alert")
            .evaluate((node) => ({
                border: getComputedStyle(node).borderColor,
                bg: getComputedStyle(node).backgroundColor,
            }));
        assert.notEqual(warning.bg, "rgba(0, 0, 0, 0)");
        await input.fill("q:测试");
        await expect(page.getByRole("alert")).toHaveCount(0);
        await input.dispatchEvent("compositionstart");
        await input.press("Enter");
        await expect(count).toHaveText("1");
        await input.dispatchEvent("compositionend");
        await submit.click();
        await expect(count).toHaveText("2");
        await expect(page.getByTestId("values")).toContainText('"q":"测试"');
        await page.getByRole("button", { name: "Clear filters" }).click();
        await expect(input).toHaveValue("");
        await expect(count).toHaveText("2");
        await submit.click();
        await expect(count).toHaveText("3");
        await page.getByRole("button", { name: "Restore URL filters" }).click();
        await expect(input).toHaveValue("q:restored state:draft");
        await expect(count).toHaveText("3");
        await page.setViewportSize({ width: 360, height: 800 });
        await input.fill("channel:");
        await expect(page.getByRole("option", { name: "channel:channel-id Stable" })).toBeVisible();
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        assert.deepEqual(errors, []);
    } finally {
        await browser.close();
    }
});
