import { formatFilterQuery } from "../src/components/filter-query";
import { BASE_URL, APIV3_DATABASE_URL } from "./fixture.ts";
import type { Browser, Page, Request } from "@playwright/test";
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
            SELECT $1,'tool-'||n,'Tool '||n FROM generate_series(1,56) n`,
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
    const context = await browser.newContext({ baseURL: BASE_URL, locale: "en-US" });
    const page = await context.newPage();
    const errors: string[] = [];

    t.after(async () => {
        await context.close();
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

test("Only known console paths serve the private SPA shell", async (t) => {
    const page = await fixture(t);
    const root = await page.request.get("/", { maxRedirects: 0 });
    assert.equal(root.status(), 307);
    assert.equal(root.headers().location, "/admin");

    for (const path of [
        "/docs",
        "/login",
        "/admin/docs",
        `${project}/repositories/apt/settings`,
        `${project}/repositories/rpm`,
        `${project}/releases/new?channel=stable`,
    ]) {
        const response = await page.request.get(path);
        assert.equal(response.status(), 200, path);
        assert.match(response.headers()["content-type"], /^text\/html/);
        assert.match(response.headers()["cache-control"], /no-store/);
        assert.match(response.headers()["content-security-policy"], /frame-ancestors 'none'/);
    }

    for (const path of [
        "/ADMIN",
        "/admin/missing",
        `${project}/repositories/unknown`,
        "/v3/missing",
        "/control/missing",
        "/assets/missing.js",
    ]) {
        const response = await page.request.get(path);
        assert.equal(response.status(), 404, path);
        assert.doesNotMatch(response.headers()["content-type"] ?? "", /^text\/html/);
    }
});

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
    await page.getByRole("menuitemradio", { name: "Dark", exact: true }).click();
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

test("Changing the interface language keeps unsaved project settings and keyboard focus", async (t) => {
    const page = await fixture(t);
    await login(page, `${project}/settings`);
    const name = page.getByRole("textbox", { name: "Project name" });
    await name.fill("未保存的名称");
    const original = await name.elementHandle();
    assert.ok(original);

    const menu = page.getByRole("button", { name: "Switch interface language" });
    await menu.focus();
    await menu.press("Enter");
    await page.getByRole("menuitemradio", { name: /简体中文/ }).press("Enter");

    const chinese = page.getByRole("button", { name: "切换界面语言" });
    await expect(chinese).toBeFocused();
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
    await expect(page.getByRole("textbox", { name: "项目名称" })).toHaveValue("未保存的名称");
    await expect(page.getByRole("button", { name: "保存设置" })).toBeEnabled();

    await chinese.click();
    await page.getByRole("menuitemradio", { name: /English/ }).click();
    await expect(name).toHaveValue("未保存的名称");
    assert.equal(await original.evaluate((element) => element.isConnected), true);
});

test("Project navigation keeps the current screen visible while the next page loads", async (t) => {
    const page = await fixture(t);
    const overviewRequests: string[] = [];
    const collect = (request: Request) => {
        const path = new URL(request.url()).pathname;
        const match = /^\/control\/projects\/[^/]+(.*)$/.exec(path);
        if (match) {
            overviewRequests.push(match[1] ?? "");
        }
    };
    page.on("request", collect);
    await login(page, project);
    const heading = page.getByRole("heading", { level: 1 });
    await expect(heading).toHaveText("Desktop");
    page.off("request", collect);
    assert.deepEqual(overviewRequests.sort(), ["", "/summary"]);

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
        await expect(page).toHaveURL(`${BASE_URL + project}/releases`);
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
        if (
            /^\/control\/(me|projects\/[^/]+\/(summary|channels|targets|settings|announcements|plans))$/.test(
                path,
            )
        ) {
            reads.push(path.slice(path.lastIndexOf("/") + 1));
        }
    });
    await sidebar.getByRole("link", { name: "Announcements" }).click();
    await expect(heading).toHaveText("Announcements");
    assert.deepEqual(reads.sort(), ["announcements", "me"]);
    reads.length = 0;
    await page.goBack();
    await expect(heading).toHaveText("Releases");
    assert.deepEqual(reads.sort(), ["me"]);
    await page.goForward();
    await expect(heading).toHaveText("Announcements");
    assert.equal(await original.evaluate((element) => element.isConnected), true);
});

test("Changing a member's role drops private project data on the next navigation", async (t) => {
    const page = await fixture(t);
    const db = new pg.Client({ connectionString: APIV3_DATABASE_URL });
    await db.connect();
    const update = (role: string) =>
        db.query(
            "UPDATE memberships SET role=$1 WHERE identity_id=(SELECT id FROM identities WHERE github_id=71) AND organization_id=$2",
            [role, org.split("/").at(-1)],
        );
    t.after(async () => {
        await update("owner");
        await db.end();
    });

    await login(page, `${project}/announcements`);
    const create = page.getByRole("button", { name: "New announcement" });
    await expect(create).toBeVisible();
    await update("viewer");

    const summary = page.waitForResponse("**/control/projects/*/summary");
    const sidebar = page.locator(".project-sidebar");
    await sidebar.getByRole("link", { name: "Releases" }).click();
    assert.equal((await summary).status(), 200);
    await expect(page.locator("h1")).toHaveText("Releases");
    const list = page.waitForRequest(/\/control\/projects\/[^/]+\/announcements(?:\?|$)/);
    await sidebar.getByRole("link", { name: "Announcements" }).click();
    await list;
    await expect(page.locator("h1")).toHaveText("Announcements");
    await expect(create).toHaveCount(0);
});

test("Signing out in a second tab revokes access in the current tab", async (t) => {
    const page = await fixture(t);
    await login(page, project);
    await expect(page.locator("h1")).toHaveText("Desktop");
    const other = await page.context().newPage();
    await other.goto("/admin");
    await other.getByRole("button", { name: "User menu" }).click();
    await other.getByRole("menuitem", { name: "Sign out" }).click();
    await page.bringToFront();
    await expect(page.getByRole("button", { name: "Sign in with GitHub" })).toBeVisible();
    await expect(page.locator(".project-sidebar")).toHaveCount(0);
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
    await expect(page).toHaveURL(`${BASE_URL + project}/releases`);
    await expect(page.locator("h1")).toHaveText("Releases");
    await expect(page.locator("main .admin-page-stack")).toHaveJSProperty("inert", false);
});

test("Release filters query one page and preserve literal search text without reloading", async (t) => {
    const page = await fixture(t);
    await login(page, `${project}/releases?state=published&q=123`);
    const search = page.locator(".project-main input").first();
    await expect(search).toHaveValue("q:123 state:published");

    const reads: string[] = [];
    page.on("request", (request) => {
        const path = new URL(request.url()).pathname;
        if (/^\/control\/(me|projects\/[^/]+\/(settings|plans))$/.test(path)) {
            reads.push(path);
        }
    });

    for (const text of ["001", "true", "null", "build+207 测试"]) {
        const pageRead = page.waitForResponse((response) => {
            const url = new URL(response.url());
            return url.pathname.endsWith("/plans") && url.searchParams.get("q") === text;
        });
        await search.fill(formatFilterQuery({ q: text, state: "published" }));
        await search.press("Escape");
        await search.press("Enter");
        await expect(page).toHaveURL((url) => url.searchParams.get("q") === text);
        await pageRead;
        await expect(search).toBeFocused();
    }
    assert.deepEqual(reads, Array(4).fill(`/control/projects/${project.split("/").at(-1)}/plans`));

    await page.locator(".project-sidebar").getByRole("link", { name: "Announcements" }).click();
    await expect(page.locator("h1")).toHaveText("Announcements");
    await page.goBack();
    await expect(search).toHaveValue('q:"build+207 测试" state:published');
    assert.equal(new URL(page.url()).searchParams.get("state"), "published");
});

test("A failed filtered page can be retried without losing the release search or project navigation", async (t) => {
    const page = await fixture(t);
    await login(page, `${project}/releases`);
    const search = page.getByPlaceholder("Search versions or commits");
    await expect(search).toBeVisible();
    const sidebar = await page.locator(".project-sidebar").elementHandle();
    assert.ok(sidebar);
    await page.route(
        "**/control/projects/*/plans?*",
        (route) => route.fulfill({ status: 503, json: { code: "UNAVAILABLE" } }),
        { times: 1 },
    );
    await search.fill('q:"nightly + release"');
    await page.getByRole("button", { name: "Search versions or commits", exact: true }).click();
    const retry = page.getByRole("button", { name: "Retry", exact: true });
    await expect(retry).toBeVisible();
    await expect(search).toHaveValue('q:"nightly + release"');
    const retried = page.waitForResponse((res) => {
        const url = new URL(res.url());
        return (
            url.pathname.endsWith("/plans")
            && url.searchParams.get("q") === "nightly + release"
            && res.ok()
        );
    });
    await retry.click();
    await retried;
    await expect(retry).toHaveCount(0);
    await expect(search).toHaveValue('q:"nightly + release"');
    assert.equal(await sidebar.evaluate((el) => el.isConnected), true);
});

test("A pending search cannot return to a list after navigation begins", async (t) => {
    const page = await fixture(t);
    await login(page, `${project}/releases`);
    const search = page.locator(".project-main input").first();
    await expect(search).toBeVisible();
    await page.clock.install();

    const release = Promise.withResolvers<void>();
    const started = page.waitForRequest("**/control/me");
    await page.route(
        "**/control/me",
        async (route) => {
            await release.promise;
            await route.continue();
        },
        { times: 1 },
    );

    const queries: string[] = [];
    page.on("request", (request) => {
        if (new URL(request.url()).pathname.endsWith("/plans")) {
            queries.push(request.url());
        }
    });
    try {
        await search.fill("an unfinished query");
        await page.locator(".project-sidebar").getByRole("link", { name: "Announcements" }).click();
        await started;
        await page.clock.fastForward(500);
        await expect(page).toHaveURL(`${BASE_URL + project}/announcements`);
    } finally {
        release.resolve();
    }
    await expect(page.locator("h1")).toHaveText("Announcements");
    assert.deepEqual(queries, []);
});

test("A slow announcement refresh cannot redirect away from another page", async (t) => {
    const page = await fixture(t);
    await login(page, `${project}/announcements`);
    const create = page.getByRole("button", { name: "New announcement" }).first();
    await expect(create).toBeVisible();
    const release = Promise.withResolvers<void>();
    const started = page.waitForRequest(
        (request) =>
            new URL(request.url()).pathname.endsWith("/announcements")
            && request.method() === "GET",
    );
    await page.route(
        "**/control/projects/*/announcements*",
        async (route) => {
            await release.promise;
            await route.continue();
        },
        { times: 1 },
    );
    const name = page.getByRole("textbox", { name: "Project name" });
    try {
        await create.click();
        await started;
        await page.getByRole("link", { name: "General", exact: true }).click();
        await expect(name).toBeVisible();
    } finally {
        release.resolve();
    }
    await name.fill("Still editing");
    await expect(name).toHaveValue("Still editing");
    await expect(page).toHaveURL(`${BASE_URL + project}/settings`);
});

test("An interrupted creation response refreshes announcements without repeating the write", async (t) => {
    const page = await fixture(t);
    await login(page, `${project}/announcements`);
    const create = page.getByRole("button", { name: "New announcement" }).first();
    await expect(create).toBeVisible();
    let writes = 0;
    await page.route("**/control/projects/*/content", async (route) => {
        writes++;
        const response = await route.fetch();
        assert.ok(response.ok());
        await route.fulfill({ status: 200, contentType: "application/json", body: "{" });
    });
    const refreshed = page.waitForResponse(
        (response) => new URL(response.url()).pathname.endsWith("/announcements") && response.ok(),
    );
    await create.click();
    await refreshed;
    await expect(page.getByText("Request failed. Please try again.")).toBeVisible();
    await expect(create).toBeEnabled();
    assert.equal(writes, 1);
    await expect(page).toHaveURL(`${BASE_URL + project}/announcements`);
});

test("Project search and keyboard navigation work on both layouts", async (t) => {
    const page = await fixture(t);
    await page.clock.install();
    await login(page, "/admin");

    const reads: URL[] = [];
    page.on("request", (request) => {
        const url = new URL(request.url());
        if (url.pathname.startsWith("/control/organizations/")) {
            reads.push(url);
        }
    });
    const overview = page.waitForResponse("**/control/organizations/*");
    await page.getByRole("link", { name: "Test organization" }).press("Enter");
    const summary = await (await overview).json();
    assert.equal(summary.project_count, 57);
    assert.equal(summary.projects.length, 5);
    assert.ok(!reads.some((url) => url.pathname.endsWith("/access")));
    await page.locator(`a[href="${org}/projects"]:visible`).first().press("Enter");
    const more = page.getByRole("button", { name: "Load more" });
    await expect(more).toBeVisible();
    await expect(page.getByRole("link", { name: "Tool 9", exact: true })).toHaveCount(0);
    await page.route(
        "**/control/organizations/*/projects?*offset=50*",
        (route) => route.abort("timedout"),
        { times: 1 },
    );
    await more.click();
    await expect(page.getByText("Request failed. Please try again.")).toBeVisible();
    await expect(page.getByRole("link", { name: "Desktop", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(page.getByRole("link", { name: "Tool 9", exact: true })).toBeVisible();
    await expect(more).toHaveCount(0);
    assert.deepEqual(
        reads
            .filter((url) => url.pathname.endsWith("/projects"))
            .map((url) => url.searchParams.get("offset")),
        [null, "50", "50"],
    );

    const search = page.getByRole("combobox", { name: "Search projects" });
    await search.fill("missing");
    await search.press("Enter");
    await expect(page.getByText("No matching projects")).toBeVisible();

    await search.fill("DESK");
    await search.press("Enter");
    const link = page.getByRole("link", { name: "Desktop", exact: true });
    await expect(link).toBeVisible();
    await page.clock.fastForward(65_000);
    const reset = page.waitForResponse("**/control/organizations/*/projects");
    await search.clear();
    await search.press("Escape");
    await search.press("Enter");
    await reset;
    await expect(more).toBeVisible();
    await expect(search).toBeFocused();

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
        "**/control/organizations/*/projects",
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
        "**/control/projects/*/summary",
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

test("Member and access rule searches cover later pages and only read their own list", async (t) => {
    const page = await fixture(t);
    const db = new pg.Client({ connectionString: APIV3_DATABASE_URL });
    await db.connect();
    t.after(() => db.end());
    const orgId = org.split("/").at(-1);
    await db.query(
        `WITH people AS (
        INSERT INTO identities(github_id,login)
        SELECT 2000+i, 'member-'||lpad(i::text,2,'0') FROM generate_series(1,55) i
        RETURNING id
    ) INSERT INTO memberships(organization_id,identity_id,role)
      SELECT $1,id,'viewer' FROM people`,
        [orgId],
    );
    await db.query(
        `INSERT INTO access_rules(organization_id,kind,org_slug,team_slug,role,created_at)
        SELECT $1,'github_team','lab','team-'||i,'editor',now()+i*interval '1 second'
        FROM generate_series(1,55) i`,
        [orgId],
    );

    const lists: string[] = [];
    page.on("response", (response) => {
        const url = new URL(response.url());
        if (url.pathname.endsWith("/access")) {
            lists.push(url.searchParams.get("list") ?? "");
        }
    });
    const more = page.getByRole("button", { name: "Load more" });
    const last = page.getByText("member-55", { exact: true }).filter({ visible: true });
    await login(page, `${org}/members`);
    await expect(more).toBeVisible();
    await expect(last).toHaveCount(0);
    await more.click();
    await expect(last).toBeVisible();
    assert.deepEqual(lists, ["members", "members"]);
    await page.getByRole("combobox", { name: "Search members" }).fill("@MEMBER-55");
    await page.getByRole("button", { name: "Search members", exact: true }).click();
    await expect(page.getByText("member-01", { exact: true })).toHaveCount(0);
    await expect(last).toBeVisible();
    await page.getByRole("button", { name: "Filter by role", exact: true }).click();
    await page.getByRole("menuitemradio", { name: "Editor", exact: true }).click();
    await page.getByRole("button", { name: "Search members", exact: true }).click();
    await expect(
        page.getByText("No matching members", { exact: true }).filter({ visible: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Filter by role", exact: true }).click();
    await page.getByRole("menuitemradio", { name: "Viewer", exact: true }).click();
    await page.getByRole("button", { name: "Search members", exact: true }).click();
    await expect(last).toBeVisible();

    lists.length = 0;
    await page.goto(`${org}/access-rules`);
    const target = page.getByText("lab/team-55", { exact: true });
    await expect(more).toBeVisible();
    await expect(target).toHaveCount(0);
    await page.getByRole("combobox", { name: "Search access rules" }).fill("LAB/team-55");
    await page.getByRole("button", { name: "Search access rules", exact: true }).click();
    await expect(target).toBeVisible();
    await expect(more).toHaveCount(0);
    assert.deepEqual(lists, ["rules", "rules"]);
    await page.getByRole("button", { name: "Filter by rule type", exact: true }).click();
    await page.getByRole("menuitemradio", { name: "GitHub user", exact: true }).click();
    await page.getByRole("button", { name: "Search access rules", exact: true }).click();
    await expect(page.getByText("No matching access rules")).toBeVisible();
});
