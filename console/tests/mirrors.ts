import { BASE_URL, APIV3_DATABASE_URL, button } from "./fixture.ts";
import { chromium, expect } from "@playwright/test";
import assert from "node:assert/strict";
import test from "node:test";
import pg from "pg";

test("Mirror setup, job stream, cancellation, retries, edits and removal", async (t) => {
    assert.match(BASE_URL, /^http:\/\/localhost:\d+$/);
    assert.match(
        new URL(APIV3_DATABASE_URL).searchParams.get("options") ?? "",
        /search_path=auth_/,
    );

    const db = new pg.Client({ connectionString: APIV3_DATABASE_URL });
    await db.connect();
    t.after(() => db.end());

    const {
        rows: [project],
    } = await db.query("SELECT id,organization_id FROM projects WHERE slug='desktop'");
    await db.query(
        "WITH o AS (INSERT INTO storage_objects(project_id,digest,bytes,state) VALUES($1,repeat('a',64),42,'ready') RETURNING *) INSERT INTO object_refs(project_id,ref_key,object_id) SELECT project_id,'mirror:example',id FROM o",
        [project.id],
    );

    const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH });
    t.after(() => browser.close());

    const page = await browser.newPage({ baseURL: BASE_URL, locale: "en-US" });
    page.setDefaultTimeout(7000);

    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    const main = page.getByRole("main");
    const dialog = page.getByRole("dialog");
    const confirm = page.getByRole("alertdialog");

    await page.goto(
        `/login?destination=/admin/organizations/${project.organization_id}/projects/${project.id}`,
    );
    await page.getByRole("button", { name: /GitHub/ }).click();
    await page.locator('a[href$="/mirrors"]').first().click();
    await expect(main.getByText("No mirrors yet")).toBeVisible();

    await button(main, "Add mirror").click();
    await dialog.getByLabel("Mirror name").fill("Main");
    await dialog
        .getByLabel("Public download base URL")
        .fill("https://downloads.example.org/updates/global/desktop/releases");
    await dialog.getByLabel("Upload endpoint").fill("sftp://cdn.example.org/releases");
    await expect(button(dialog, "Add mirror")).toBeDisabled();
    await expect(dialog.getByLabel("SSH host key SHA-256 fingerprint")).toBeVisible();

    await button(dialog, "HTTPS").click();
    await button(dialog, "Add mirror").click();
    await button(main, "Main").click();
    await button(dialog, "Resync").click();
    await button(confirm, "Confirm").click();
    await button(dialog, "View progress").click();
    await expect(dialog.getByText("Queued")).toBeVisible();

    await db.query(
        "UPDATE jobs SET state='running',progress=45,generation=1,attempt=1,lease=gen_random_uuid(),lease_until=now()+interval '1 minute'",
    );
    await expect(dialog.getByText("45%")).toBeVisible();

    await button(dialog, "Cancel job").click();
    await expect(dialog.getByText("Sync cancelled")).toBeVisible();

    await button(dialog, "Retry job").click();
    await expect(dialog.getByText("Queued")).toBeVisible();

    await button(dialog, "Close").last().click();
    await button(dialog, "Close").last().click();

    for (const width of [1360, 1280, 1152, 1025, 1024, 375, 320]) {
        await page.setViewportSize({ width, height: 780 });
        await expect(main.getByTestId("admin-table-cards")).toBeVisible();
        await expect(button(main, "Copy public URL")).toBeInViewport({ ratio: 1 });
        await expect(button(main, "Delete mirror")).toBeInViewport({ ratio: 1 });
    }

    await button(main, "Edit mirror").click();
    await dialog.getByLabel("Mirror name").fill("Backup");
    await button(dialog, "Save changes").click();
    await expect(button(main, "Backup")).toBeVisible();
    assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
    );

    await page.setViewportSize({ width: 1360, height: 780 });
    const announcements = page
        .locator(".project-sidebar")
        .getByRole("link", { name: "Announcements" });
    const mirrors = page.locator(".project-sidebar").getByRole("link", { name: "Mirrors" });
    await announcements.click();
    await expect(page.locator("h1")).toHaveText("Announcements");
    await mirrors.click();
    const toggle = button(main, "Enabled Backup");
    await expect(toggle).toBeEnabled();
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect(toggle).toBeEnabled();
    await button(main, "Edit mirror").click();
    await dialog.getByRole("checkbox", { name: /Enable mirror/ }).check();
    await button(dialog, "Save changes").click();
    await expect(dialog).toHaveCount(0);
    await expect(toggle).toHaveAttribute("aria-pressed", "true");

    const committed = Promise.withResolvers<number>();
    const release = Promise.withResolvers<void>();
    await page.route(
        "**/control/projects/*/mirrors",
        async (route) => {
            const response = await route.fetch();
            committed.resolve(response.status());
            await release.promise;
            await route.fulfill({ response });
        },
        { times: 1 },
    );
    const completed = page.waitForEvent(
        "requestfinished",
        (req) => req.method() === "POST" && req.url().endsWith("/mirrors"),
    );
    try {
        await toggle.click();
        assert.equal(await committed.promise, 200);
        await announcements.click();
        await expect(page.locator("h1")).toHaveText("Announcements");
    } finally {
        release.resolve();
    }
    await completed;
    await page.getByRole("link", { name: "General", exact: true }).click();
    await main.getByRole("textbox", { name: "Project name" }).fill("After delayed mirror save");
    await button(main, "Save settings").click();
    await expect(page.getByText("Project settings updated")).toBeVisible();
    await mirrors.click();
    await button(main, "Delete mirror").click();
    await button(confirm, "Delete mirror").click();
    await expect(main.getByText("No mirrors yet")).toBeVisible();
    await page.setViewportSize({ width: 1360, height: 780 });
    await page.getByRole("link", { name: "General", exact: true }).click();
    await main.getByRole("textbox", { name: "Project name" }).fill("Desktop after mirror edit");
    await button(main, "Save settings").click();
    await expect(page.getByText("Project settings updated")).toBeVisible();
    assert.deepEqual(errors, []);
});
