import { BASE_URL, APIV3_DATABASE_URL } from "./fixture.ts";
import { chromium, expect } from "@playwright/test";
import assert from "node:assert/strict";
import test from "node:test";
import pg from "pg";

test("Keep active repositories and Sparkle feeds independent of their paginated history", async (t) => {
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

    const {
        rows: [stable, beta],
    } = await db.query(
        "INSERT INTO channels(project_id,name,slug) VALUES ($1,'Stable','stable'),($1,'Beta','beta') RETURNING id",
        [project.id],
    );
    const repo = {
        enabled: true,
        label: "Desktop",
        component: "main",
        packageNames: ["desktop"],
        validHours: 336,
        retainDays: 14,
        keepSnapshots: 10,
        maxVersions: 3,
    };
    const sparkle = {
        enabled: true,
        title: "Desktop",
        description: "Updates",
        language: "en",
        bundleIdentifier: "org.desktop.client",
        criticalUpdate: false,
        inlineNotes: true,
        mirrors: false,
    };

    await db.query("INSERT INTO distribution_settings(project_id,settings) VALUES ($1,$2)", [
        project.id,
        { apt: repo, rpm: repo, sparkle },
    ]);
    await db.query(
        `INSERT INTO package_repositories(project_id,format,enabled) VALUES ($1,'apt',true),($1,'rpm',true)`,
        [project.id],
    );
    await db.query(
        `INSERT INTO repository_snapshots(project_id,channel_id,format,arch,verified_at,published_at,is_current,valid_until,created_at)
      SELECT $1,$2,'apt','all',now(),now(),n=1,now()+interval '1 day',now()-make_interval(secs=>56-n) FROM generate_series(1,56) n
    `,
        [project.id, stable.id],
    );
    await db.query(
        `INSERT INTO repository_snapshots(project_id,channel_id,format,arch,verified_at,published_at,is_current,valid_until)
      VALUES ($1,$2,'rpm','x86_64',now(),now(),true,now()+interval '1 day')`,
        [project.id, beta.id],
    );

    await db.query(
        `WITH blobs AS (
       INSERT INTO storage_objects(project_id,digest,bytes,state)
       SELECT $1,encode(sha256(n::text::bytea),'hex'),n,'ready' FROM generate_series(1,57) n RETURNING *
    )
    INSERT INTO repository_packages(project_id,format,path,sha256,size_bytes,verified_at,object_id,package_name,package_version,native_arch)
    SELECT $1,CASE WHEN bytes=57 THEN 'rpm' ELSE 'apt' END,'pool/desktop-'||lpad(bytes::text,2,'0')||CASE WHEN bytes=57 THEN '.rpm' ELSE '.deb' END,digest,bytes,now(),id,'desktop','1.'||bytes,'amd64' FROM blobs`,
        [project.id],
    );
    await db.query(`INSERT INTO repository_snapshot_packages(snapshot_id,project_id,format,path)
      SELECT s.id,s.project_id,s.format,r.path FROM repository_snapshots s JOIN repository_packages r USING(project_id,format)
      WHERE s.is_current`);

    await db.query(
        "INSERT INTO sparkle_feeds(project_id,title,enabled) VALUES ($1,'Desktop',true)",
        [project.id],
    );
    await db.query(
        "INSERT INTO project_targets(project_id,platform,arch,package_format,delivery) VALUES ($1,'macos','universal','macos-app','direct')",
        [project.id],
    );
    await db.query(
        `INSERT INTO release_descriptions(id,project_id,version,version_code,published_at)
        SELECT gen_random_uuid(),$1,'3.0.'||n,n,now() FROM generate_series(1,65) n`,
        [project.id],
    );
    await db.query(
        `INSERT INTO sparkle_publications(project_id,channel_id,release_id,arch,package_format,revision,kind,xml,mldsa,rsa,expires_at,verified_at,published_at,is_current,build_number)
      SELECT project_id,CASE WHEN version_code=65 THEN $2::uuid ELSE $3::uuid END,id,'universal','macos-app',version_code,'release',convert_to(version,'UTF8'),decode(repeat('00',4627),'hex'),decode(repeat('00',512),'hex'),now()+interval '1 day',now(),now(),version_code IN (1,65),version_code
      FROM release_descriptions WHERE project_id=$1`,
        [project.id, beta.id, stable.id],
    );

    const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH });
    t.after(() => browser.close());
    const page = await browser.newPage({ baseURL: BASE_URL, locale: "en-US" });
    page.setDefaultTimeout(6000);
    const root = `/admin/organizations/${project.organization_id}/projects/${project.id}`;
    const apt = `${root}/repositories/apt`;
    const api = `/control/projects/${project.id}/distribution`;
    const requests: URL[] = [];
    page.on("request", (request) => {
        const url = new URL(request.url());
        if (url.pathname.startsWith("/control/")) {
            requests.push(url);
        }
    });
    await page.goto(`/login?destination=${encodeURIComponent(`${apt}?tab=packages`)}`);
    await page.getByRole("button", { name: /GitHub/ }).click();

    const label = (value: string) => page.getByText(value, { exact: true });
    const next = page.getByRole("link", { name: "Next page" });
    await expect(label("desktop-01.deb")).toBeVisible();
    await expect(page.getByText(/^desktop-\d+\.deb$/)).toHaveCount(50);
    assert.equal(requests.filter((r) => r.pathname.endsWith("/packages")).length, 1);
    assert.equal(requests.filter((r) => r.pathname === `${api}/delivery`).length, 1);
    assert.ok(requests.every((r) => !/\/(keys|key-history|release-settings)$/.test(r.pathname)));
    await next.click();
    await expect(label("desktop-56.deb")).toBeVisible();
    await expect(label("desktop-01.deb")).toHaveCount(0);
    await page.getByRole("link", { name: "Previous page" }).click();
    await expect(label("desktop-01.deb")).toBeVisible();
    await page.getByRole("searchbox").fill("desktop-55");
    await expect(label("desktop-55.deb")).toBeVisible();
    await expect(next).toHaveCount(0);

    await page.goto(`${apt}?tab=packages&channel=${stable.id}`);
    await expect(label("desktop-01.deb")).toBeVisible();
    assert.ok(requests.some((r) => r.pathname === `${api}/channels/${stable.id}/packages`));
    await page.goto(`${root}/repositories/rpm?tab=packages&channel=${beta.id}`);
    await expect(label("desktop-57.rpm")).toBeVisible();

    await page.goto(`${apt}?tab=snapshots&channel=${stable.id}`);
    await expect(next).toBeVisible();
    await next.click();
    await expect(page.getByRole("link", { name: "Previous page" })).toBeVisible();
    const response = await page.request.get(`${api}/channels/${stable.id}/pointers`);
    assert.equal(response.status(), 200);
    const pointers = await response.json();
    assert.equal(pointers.items.length, 1);
    assert.equal(pointers.items[0].revision, 1);
    assert.equal(pointers.items[0].publication.packageCount, 56);

    await page.goto(`${apt}?tab=packages&channel=${stable.id}`);
    await next.click();
    await expect(label("desktop-56.deb")).toBeVisible();
    const lastPage = page.url();
    await db.query(
        `UPDATE repository_snapshot_packages
           SET snapshot_id=(SELECT id FROM repository_snapshots WHERE project_id=$1 AND format='apt' AND NOT is_current ORDER BY created_at DESC LIMIT 1)
           WHERE project_id=$1 AND format='apt' AND path > 'pool/desktop-50.deb'`,
        [project.id],
    );
    await page.reload();
    await expect(label("desktop-01.deb")).toBeVisible();
    await expect(page).toHaveURL(`${apt}?tab=packages&channel=${stable.id}`);
    await expect(next).toHaveCount(0);
    const changed = new URL(lastPage);
    changed.searchParams.delete("channel");
    await page.goto(changed.href);
    await expect(label("desktop-01.deb")).toBeVisible();
    await expect(page).toHaveURL(`${apt}?tab=packages`);
    await expect(next).toBeVisible();
    const updated = await page.request.get(`${api}/channels/${stable.id}/pointers`);
    assert.equal((await updated.json()).items[0].publication.packageCount, 50);

    requests.length = 0;
    await page.goto(`${root}/sparkle?channel=${stable.id}`);
    await expect(label("3.0.1")).toBeVisible();
    const appcasts = await page.request.get(`${api}/sparkle?channel=${stable.id}`);
    assert.equal(appcasts.status(), 200);
    const { items } = await appcasts.json();
    const downloaded = await page.request.get(`${api}/sparkle/${items[0].id}`);
    assert.equal(downloaded.status(), 200);
    assert.match(downloaded.headers()["content-disposition"], /attachment; filename=appcast.xml/);
    assert.equal(await downloaded.text(), items[0].version);
    assert.ok(!requests.some((r) => r.pathname === `${api}/sparkle`));
    await page.goto(`${root}/sparkle?tab=publications`);
    await expect(label("3.0.65")).toBeVisible();
    await expect(label("3.0.1")).toHaveCount(0);
    await expect(page.getByText(/^3\.0\.\d+$/)).toHaveCount(30);
    const more = page.getByRole("button", { name: /Show more/ });
    await more.click();
    await expect(label("3.0.6")).toBeVisible();
    await more.click();
    await expect(label("3.0.1")).toBeVisible();
    await expect(more).toHaveCount(0);
    await expect(page.getByText(/^3\.0\.\d+$/)).toHaveCount(65);
    assert.equal(requests.filter((r) => r.pathname === `${api}/sparkle`).length, 3);
    await page.goto(`${root}/sparkle?tab=publications&state=verified&channel=${beta.id}`);
    await expect(label("3.0.65")).toBeVisible();
    await expect(label("3.0.1")).toHaveCount(0);
    await expect(more).toHaveCount(0);
    await page.setViewportSize({ width: 375, height: 800 });
    await expect
        .poll(() => page.evaluate(() => document.body.scrollWidth <= innerWidth))
        .toBe(true);
    await db.query(
        `INSERT INTO distribution_keys(project_id,usage,algorithm,key_id,material,token_digest,scheme,created_at,retired_at)
         SELECT $1, CASE WHEN i=1 THEN 'apt' ELSE 'rpm' END, 'openpgp',
             lpad(to_hex(i),64,'0'), '', lpad(to_hex(i+100),64,'0'), 'openpgp-rsa4096', now(), now()
         FROM generate_series(1,57) i`,
        [project.id],
    );
    requests.length = 0;
    await page.setViewportSize({ width: 1366, height: 900 });
    await page.goto(`${root}/settings/signing-keys`);
    const keys = page.getByText("openpgp-rsa4096", { exact: true });
    await expect(keys).toHaveCount(50);
    assert.equal(requests.filter((r) => r.pathname === `${api}/key-history`).length, 1);
    assert.ok(requests.every((r) => !r.pathname.endsWith("/keys")));
    await next.click();
    await expect(keys).toHaveCount(7);
    const filter = page.getByRole("combobox", { name: "Filter by usage" });
    await filter.fill("usage:apt_repo");
    await filter.press("Escape");
    await filter.press("Enter");
    await expect(keys).toHaveCount(1);
    await expect(next).toHaveCount(0);
    await expect(page).toHaveURL(`${root}/settings/signing-keys?usage=apt_repo`);
    await filter.fill("usage:rpm_repo");
    await filter.press("Escape");
    await filter.press("Enter");
    await expect(keys).toHaveCount(50);
    await next.click();
    await expect(keys).toHaveCount(6);
    await page.goBack();
    await expect(keys).toHaveCount(50);
});
