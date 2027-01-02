import { BASE_URL, APIV3_DATABASE_URL } from "./fixture.ts";
import { chromium, expect } from "@playwright/test";
import assert from "node:assert/strict";
import test from "node:test";
import pg from "pg";

test("Browse published releases as a viewer, filter across pages and read translated notes", async (t) => {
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
        `INSERT INTO channels(project_id,name,slug) VALUES ($1,'Stable','stable'),($1,'Beta','beta')`,
        [project.id],
    );
    await db.query(
        `INSERT INTO release_descriptions(id,project_id,version,version_code,published_at)
        SELECT gen_random_uuid(),$1,'2.15.'||n,524+n,now()-make_interval(secs=>3000-n) FROM generate_series(0,2999) n`,
        [project.id],
    );
    await db.query(`INSERT INTO release_indexes(project_id,channel_id,release_id,body,published_at)
        SELECT r.project_id,c.id,r.id,convert_to(r.version,'UTF8'),r.published_at FROM release_descriptions r
        JOIN channels c ON c.project_id=r.project_id AND c.slug=CASE WHEN r.version='2.15.0' THEN 'stable' ELSE 'beta' END`);
    await db.query(`INSERT INTO release_notes(release_id,locale,markdown) SELECT id,lang,content FROM release_descriptions
        CROSS JOIN (VALUES ('en-US','**Faster loading**'),('zh-CN','提升了启动速度。')) n(lang,content) WHERE version='2.15.0'`);

    await db.query(`INSERT INTO release_plans(
        id, project_id, channel_id, release_id, state, approval, policy_revision, source_revision,
        config, commit_sha, scheduled, repository_id, created_at, updated_at, published_at)
        SELECT r.id,r.project_id,i.channel_id,r.id,'published','{}'::bytea,1,1,
          '{"source":{"repository":"example/project"},"policy":{"repositories":[],"sparkle":false,"github":false,"mirrors":false}}',
          left(encode(sha256(r.id::text::bytea),'hex'),40),true,42,r.published_at,r.published_at,r.published_at
        FROM release_descriptions r JOIN release_indexes i ON i.release_id=r.id`);

    await db.query(
        "UPDATE memberships SET role='viewer' WHERE identity_id=(SELECT id FROM identities WHERE github_id=71)",
    );

    const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH });
    t.after(() => browser.close());

    const page = await browser.newPage({ baseURL: BASE_URL, locale: "en-US" });
    page.setDefaultTimeout(7000);
    const path = `/admin/organizations/${project.organization_id}/projects/${project.id}/releases`;

    const requests: URL[] = [];
    page.on("request", (request) => {
        const url = new URL(request.url());
        if (url.pathname.endsWith("/plans")) {
            requests.push(url);
        }
    });

    await page.goto(`/login?destination=${encodeURIComponent(path)}`);
    await page.getByRole("button", { name: /GitHub/ }).click();

    const version = (name: string) => page.getByRole("link", { name, exact: true });

    await expect(version("2.15.2999")).toBeVisible();

    await expect(page.getByRole("link", { name: /^2\.15\./ })).toHaveCount(50);
    assert.equal(requests.length, 1);
    const search = page.getByPlaceholder("Search versions or commits");
    await search.fill("not-submitted");
    await page.getByRole("link", { name: "Next page" }).click();
    await expect(search).toHaveValue("");
    await expect(version("2.15.2949")).toBeVisible();
    assert.equal(requests.length, 2);
    assert.ok(requests[1].searchParams.get("cursor"));
    await page.getByRole("link", { name: "Previous page" }).click();
    await expect(version("2.15.2999")).toBeVisible();
    await page.goBack();
    await expect(version("2.15.2949")).toBeVisible();
    await search.fill("channel:");
    await page.getByRole("option", { name: / Stable$/ }).click();
    await page.route("**/control/projects/*/plans?*", (route) => route.abort("timedout"), {
        times: 1,
    });
    await search.press("Enter");
    await expect(page.getByText("Request failed. Please try again.")).toBeVisible();
    const channelId = new URL(page.url()).searchParams.get("channel")!;
    await expect(search).toHaveValue(`channel:${channelId}`);
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(version("2.15.2999")).toHaveCount(0);
    await expect(version("2.15.0")).toBeVisible();

    assert.ok(requests.at(-1)?.searchParams.has("channel"));
    assert.equal(requests.at(-1)?.searchParams.has("cursor"), false);
    await search.fill(`q:2.15.0 channel:${channelId}`);
    await search.press("Escape");
    await search.press("Enter");
    await expect(page).toHaveURL((url) => url.searchParams.get("q") === "2.15.0");

    await page.reload();
    await expect(page.getByPlaceholder("Search versions or commits")).toHaveValue(
        `q:2.15.0 channel:${channelId}`,
    );

    await version("2.15.0").click();
    await expect(page.getByRole("button", { name: "Cancel release" })).toHaveCount(0);
    await expect(page.getByText("Faster loading")).toBeVisible();

    await page.reload();
    await page.getByLabel("Release notes language").selectOption("zh-CN");
    await expect(page.getByText("提升了启动速度。")).toBeVisible();

    await page.setViewportSize({ width: 375, height: 800 });
    await expect
        .poll(() => page.evaluate(() => document.body.scrollWidth <= innerWidth))
        .toBe(true);

    const {
        rows: [beta],
    } = await db.query("SELECT id FROM channels WHERE project_id=$1 AND slug='beta'", [project.id]);
    const channel = path.replace(/releases$/, `channels/${beta.id}`);
    requests.length = 0;
    await page.goto(channel);
    await expect(version("2.15.2999")).toBeVisible();
    await expect(page.getByRole("link", { name: /^2\.15\./ })).toHaveCount(4);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].searchParams.get("limit"), "4");
    assert.equal(requests[0].searchParams.get("channel"), beta.id);
    await page.goto(`${channel}?tab=history`);
    await expect(page.getByRole("link", { name: /^2\.15\./ })).toHaveCount(50);
    await page.getByRole("link", { name: "Next page" }).click();
    await expect(version("2.15.2949")).toBeVisible();
    assert.equal(requests.length, 3);
    assert.equal(requests[2].searchParams.get("channel"), beta.id);
    assert.ok(requests[2].searchParams.get("cursor"));
    const changed = new URL(path, BASE_URL);
    changed.searchParams.set("q", "2.15.0");
    changed.searchParams.set("cursor", requests[2].searchParams.get("cursor")!);
    await page.goto(changed.href);
    await expect(version("2.15.0")).toBeVisible();
    await expect(page).toHaveURL(`${path}?q=2.15.0`);
    await page.goBack();
    await expect(version("2.15.2949")).toBeVisible();

    await page.clock.install();
    await db.query(
        "UPDATE release_plans SET state='building', published_at=NULL WHERE id = (SELECT id FROM release_descriptions WHERE version='2.15.2999')",
    );
    requests.length = 0;
    await page.goto(`${path}?state=published&channel=${beta.id}`);
    await expect(version("2.15.2998")).toBeVisible();
    await expect(version("2.15.2999")).toHaveCount(0);
    assert.equal(requests.length, 1);
    await page.getByRole("link", { name: "Next page" }).click();
    await expect(version("2.15.2948")).toBeVisible();
    await page.getByRole("link", { name: "Previous page" }).click();
    await expect(version("2.15.2998")).toBeVisible();
    await expect(page).toHaveURL((url) => !url.searchParams.has("cursor"));
    assert.equal(requests.length, 3);
    requests.length = 0;
    await db.query(
        "UPDATE release_plans SET state='published',published_at=now() WHERE state='building'",
    );
    await page.clock.runFor(11000);
    await expect(version("2.15.2999")).toBeVisible();
    await expect(page.getByRole("link", { name: /^2\.15\./ })).toHaveCount(50);
    assert.equal(requests.length, 1);
    await page.clock.runFor(22000);
    assert.equal(requests.length, 1);
});
