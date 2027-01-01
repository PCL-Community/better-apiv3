import { BASE_URL, APIV3_DATABASE_URL } from "./fixture.ts";
import type { Browser, Page } from "@playwright/test";
import { chromium, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { after, before, test, type TestContext } from "node:test";
import pg from "pg";

let browser: Browser;
let org: string;
let project: string;

before(async () => {
    assert.match(BASE_URL, /^http:\/\/localhost:\d+$/);

    const fixture = new URL(APIV3_DATABASE_URL);
    assert.match(fixture.pathname, /_test$/);
    assert.match(fixture.searchParams.get("options") ?? "", /search_path=auth_[a-f0-9]{32}$/);

    const db = new pg.Client({ connectionString: APIV3_DATABASE_URL });
    await db.connect();

    try {
        const {
            rows: [row],
        } = await db.query("SELECT id, organization_id FROM projects WHERE slug='desktop'");
        await db.query(
            `INSERT INTO projects(organization_id,slug,name)
            SELECT $1,'tool-'||n,'Tool '||n FROM generate_series(1,10) n`,
            [row.organization_id],
        );

        org = `/admin/organizations/${row.organization_id}`;
        project = `${org}/projects/${row.id}`;
    } finally {
        await db.end();
    }

    browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH });
});

after(async () => await browser?.close());

async function fixture(t: TestContext) {
    const page = await browser.newPage({ baseURL: BASE_URL, locale: "en-US" });
    const errors: string[] = [];

    t.after(async () => {
        await page.close();
        assert.deepEqual(errors, []);
    });

    page.on("pageerror", (e) => errors.push(e.message));
    page.setDefaultTimeout(8000);

    return page;
}

async function login(page: Page, path: string) {
    await page.goto(path);
    await page.getByRole("button", { name: "Sign in with GitHub" }).click();
}

test("Authenticated links preserve their query and sign-out revokes the session", async (t) => {
    const page = await fixture(t);
    const path = `${project}/releases?state=published`;
    await login(page, path);
    await expect(page).toHaveURL(BASE_URL + path);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Releases");

    await page.getByRole("button", { name: "User menu" }).click();
    await expect(page.getByRole("menuitem", { name: "Account security" })).toHaveAttribute(
        "href",
        "/admin/security",
    );

    const logout = page.waitForResponse(
        (r) => r.url() === `${BASE_URL}/control/logout` && r.request().method() === "POST",
    );
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    assert.equal((await logout).status(), 204);
    await expect(page.getByRole("button", { name: "Sign in with GitHub" })).toBeVisible();
    assert.equal((await page.request.get("/control/me")).status(), 401);
});

test("Locale and color mode survive navigation after a login error", async (t) => {
    const page = await fixture(t);
    await page.goto("/login?error=access_denied&destination=https://example.invalid/");
    await expect(page.getByText("You canceled GitHub authorization.")).toBeVisible();

    await page.getByRole("button", { name: "Sign in with GitHub" }).click();
    await expect(page).toHaveURL(`${BASE_URL}/admin`);

    await page.getByRole("button", { name: /Switch theme/ }).click();
    await page.getByRole("button", { name: /Switch theme/ }).click();
    await page.getByRole("button", { name: "Switch interface language" }).click();
    await page.getByRole("menuitemradio", { name: /简体中文/ }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("组织");

    const scripts = Promise.withResolvers<void>();
    await page.route("**/*.js", async (route) => {
        await scripts.promise;
        await route.continue();
    });

    try {
        await page.goto(project, { waitUntil: "commit" });
        await expect(page.locator("html")).toHaveCSS("background-color", "rgb(13, 17, 23)");
    } finally {
        scripts.resolve();
    }

    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Desktop");
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
    await expect(page.locator("html")).toHaveCSS("background-color", "rgb(13, 17, 23)");
});

test("Project navigation keeps the current screen visible while the next page loads", async (t) => {
    const page = await fixture(t);
    await login(page, project);
    const heading = page.getByRole("heading", { level: 1 });
    await expect(heading).toHaveText("Desktop");

    const sidebar = page.locator(".project-sidebar");
    const original = await sidebar.elementHandle();
    assert.ok(original);
    const response = Promise.withResolvers<void>();
    await page.route(
        "**/control/me",
        async (route) => {
            await response.promise;
            await route.continue();
        },
        { times: 1 },
    );

    try {
        await sidebar.getByRole("link", { name: "Releases" }).click();
        await expect(page).toHaveURL(BASE_URL + project + "/releases");
        await expect(page.locator("h1")).toHaveText("Desktop");
        await expect(page.locator("h1")).toBeVisible();
        await expect(page.locator("main .admin-page-stack")).toHaveJSProperty("inert", true);
        await expect(sidebar).toBeVisible();
    } finally {
        response.resolve();
    }

    await expect(heading).toHaveText("Releases");

    const reads: string[] = [];
    page.on("request", (request) => {
        const path = new URL(request.url()).pathname;
        if (/^\/control\/(me|projects\/[^/]+\/(settings|announcements|plans))$/.test(path)) {
            reads.push(path.slice(path.lastIndexOf("/") + 1));
        }
    });
    await sidebar.getByRole("link", { name: "Announcements" }).click();
    await expect(heading).toHaveText("Announcements");
    assert.deepEqual(reads.sort(), ["announcements", "me", "settings"]);
    reads.length = 0;
    await page.goBack();
    await expect(heading).toHaveText("Releases");
    assert.deepEqual(reads.sort(), ["me", "plans", "settings"]);
    await page.goForward();
    await expect(heading).toHaveText("Announcements");
    assert.equal(await original.evaluate((element) => element.isConnected), true);
});

test("A delayed announcement list cannot replace a newer screen", async (t) => {
    const page = await fixture(t);
    await login(page, project);
    const sidebar = page.locator(".project-sidebar");
    const started = page.waitForRequest("**/control/projects/*/announcements");
    const resume = Promise.withResolvers<void>();
    const finished = Promise.withResolvers<void>();

    await page.route("**/control/projects/*/announcements", async (route) => {
        await resume.promise;
        await route.continue();
        finished.resolve();
    });

    try {
        await sidebar.getByRole("link", { name: "Announcements" }).click();
        await started;
        await sidebar.getByRole("link", { name: "Releases" }).click();
        await expect(page.locator("h1")).toHaveText("Releases");
    } finally {
        resume.resolve();
    }

    await finished.promise;
    await page.waitForLoadState("networkidle");
    await expect(page).toHaveURL(BASE_URL + project + "/releases");
    await expect(page.locator("h1")).toHaveText("Releases");
    await expect(page.locator("main .admin-page-stack")).toHaveJSProperty("inert", false);
});

test("Release filters keep literal search text and do not reload the page", async (t) => {
    const page = await fixture(t);
    await login(page, project + "/releases?state=published&q=123");
    const search = page.locator(".project-main input").first();
    await expect(search).toHaveValue("123");

    const reads: string[] = [];
    page.on("request", (request) => {
        const path = new URL(request.url()).pathname;
        if (/^\/control\/(me|projects\/[^/]+\/(settings|plans))$/.test(path)) {
            reads.push(path);
        }
    });

    for (const text of ["001", "true", "null", "build+207 测试"]) {
        await search.fill(text);
        await expect(page).toHaveURL((url) => url.searchParams.get("q") === text);
    }
    assert.deepEqual(reads, []);

    await page.locator(".project-sidebar").getByRole("link", { name: "Announcements" }).click();
    await expect(page.locator("h1")).toHaveText("Announcements");
    await page.goBack();
    await expect(search).toHaveValue("build+207 测试");
    assert.equal(new URL(page.url()).searchParams.get("state"), "published");
});

test("Project search and keyboard navigation work on both layouts", async (t) => {
    const page = await fixture(t);
    await login(page, "/admin");

    await page.getByRole("link", { name: "Test organization" }).press("Enter");
    await page.locator(`a[href="${org}/projects"]:visible`).first().press("Enter");

    const search = page.getByRole("textbox", { name: "Search projects" });
    await search.fill("missing");
    await expect(page.getByText("No matching projects")).toBeVisible();

    await search.fill("DESK");
    const link = page.getByRole("link", { name: "Desktop", exact: true });
    await expect(link).toBeVisible();

    await page.setViewportSize({ width: 360, height: 800 });
    await expect(page.getByTestId("admin-table-cards")).toBeVisible();

    await link.press("Enter");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Desktop");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

    await page.goBack();
    await expect(page).toHaveURL(`${BASE_URL + org}/projects`);
});

test("An organization load failure keeps navigation available during recovery", async (t) => {
    const page = await fixture(t);

    await page.route(
        "**/control/organizations/*",
        (route) => route.fulfill({ status: 503, json: { code: "SERVICE_UNAVAILABLE" } }),
        { times: 1 },
    );
    await login(page, `${org}/projects`);

    const retry = page.getByRole("button", { name: "Retry" });
    await expect(retry).toBeVisible();
    await expect(page.locator(".admin-topbar")).toBeVisible();
    await expect(page.locator(".admin-sidebar")).toBeVisible();

    await retry.click();
    await expect(page.getByRole("textbox", { name: "Search projects" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Desktop", exact: true })).toBeVisible();
});

test("Missing projects and transient load failures have different recovery paths", async (t) => {
    const page = await fixture(t);
    await login(page, `${org}/projects/${crypto.randomUUID()}`);
    await expect(page.getByRole("link", { name: "Back to console" })).toHaveAttribute(
        "href",
        "/admin",
    );
    await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(0);

    await page.route(
        "**/control/projects/*/settings",
        (route) => route.fulfill({ status: 503, json: { code: "SERVICE_UNAVAILABLE" } }),
        { times: 1 },
    );

    await page.goto(project);
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Desktop");
});

test("The public reference loads anonymously and the console reference requires login", async (t) => {
    const page = await fixture(t);
    assert.equal((await page.request.get("/control/openapi.json")).status(), 401);

    await page.goto("/docs");
    await expect(page.locator("#reference")).toContainText("better-apiv3 Public API");

    await login(page, "/admin/docs");
    await expect(page.locator("#reference")).toContainText("better-apiv3 Console API");

    const response = await page.request.get("/control/openapi.json");
    assert.equal(response.status(), 200);
    assert.equal(response.headers()["cache-control"], "no-store");

    const contract = await response.json();
    assert.ok(contract.paths["/control/projects/{id}/plans"].post.requestBody);
});
