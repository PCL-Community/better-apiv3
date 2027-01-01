import { chromium, expect } from "@playwright/test";
import assert from "node:assert/strict";
import test from "node:test";
import pg from "pg";
import { BASE_URL, APIV3_DATABASE_URL, button } from "./fixture.ts";
import { enrollTestPasskey } from "./passkeys.ts";
import { refresh } from "./vite.ts";

test("Vite keeps edits and login through React and CSS hot updates", async (t) => {
    const fixture = new URL(APIV3_DATABASE_URL);
    assert.match(fixture.pathname, /_test$/);
    assert.match(fixture.searchParams.get("options") ?? "", /search_path=auth_[a-f0-9]{32}$/);
    const db = new pg.Client({ connectionString: APIV3_DATABASE_URL });
    await db.connect();
    t.after(() => db.end());

    const {
        rows: [project],
    } = await db.query("SELECT id, organization_id FROM projects WHERE slug='desktop'");
    const path = `/admin/organizations/${project.organization_id}/projects/${project.id}/settings`;
    const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH });
    t.after(() => browser.close());
    const page = await browser.newPage({ baseURL: BASE_URL, locale: "en-US" });
    page.setDefaultTimeout(15000);
    const errors: string[] = [];
    page.on("console", (message) => {
        if (message.type() === "error" && !message.text().startsWith("Failed to load resource:")) {
            errors.push(message.text());
        }
    });
    page.on("pageerror", (error) => errors.push(error.message));

    const root = await page.request.get("/", { maxRedirects: 0 });
    assert.equal(root.status(), 307);
    assert.equal(root.headers().location, "/admin");
    assert.equal((await page.request.get("/control/me")).status(), 401);
    for (const url of ["/v3/health", "/api/v3/unknown"]) {
        const res = await page.request.get(url);
        assert.match(res.headers()["content-type"], /json/);
    }
    for (const url of ["/controller", "/v30", "/api/v30"]) {
        const res = await page.request.get(url, { headers: { accept: "text/html" } });
        assert.match(res.headers()["content-type"], /html/);
    }

    await page.goto(path);
    await button(page, "Sign in with GitHub").click();
    await expect(page).toHaveURL(BASE_URL + path);
    await enrollTestPasskey(page, "en-US");
    await page.goto(path);

    const name = page.getByRole("textbox", { name: "Project name" });
    await name.fill("Desktop Canary");
    const field = await name.elementHandle();
    assert.ok(field);
    const html = page.locator("html");
    await expect(html).toHaveAttribute("data-form-revision", "0");

    await expect(html).toHaveAttribute("data-form-revision", await refresh("react"));
    await expect(html).toHaveCSS("--test-revision", await refresh("css"));
    await expect(name).toHaveValue("Desktop Canary");
    await expect(name).toBeFocused();
    assert.ok(await field.evaluate((element) => element.isConnected));

    await button(page, "Save settings").click();
    await expect(page.getByText("Project settings updated")).toBeVisible();
    const metadata = await page.request.get("/v3/lab/desktop/");
    assert.equal((await metadata.json()).project.name, "Desktop Canary");
    assert.deepEqual(errors, []);
});
