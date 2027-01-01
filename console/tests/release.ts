import { BASE_URL, APIV3_DATABASE_URL, type Scope } from "./fixture.ts";
import type { Request } from "@playwright/test";
import { chromium, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { constants, createHash, generateKeyPairSync, sign } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import pg from "pg";
import { enrollTestPasskey } from "./passkeys.ts";

type SigningKey = { algorithm: string; spkiBase64: string; tokenDigest: string };

test("Connect a repository, configure channels, register this device, publish a draft and cancel the queued release", async (t) => {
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

    const root = `/admin/organizations/${project.organization_id}/projects/${project.id}`;
    const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH });
    t.after(() => browser.close());

    const context = await browser.newContext({ baseURL: BASE_URL, locale: "en-US" });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);

    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("response", (response) => {
        if (response.status() >= 400) {
            console.error(response.status(), new URL(response.url()).pathname);
        }
    });

    const button = (name: string, scope: Scope = page) =>
        scope.getByRole("button", { name, exact: true });
    const link = (name: string, scope: Scope = page) =>
        scope.getByRole("link", { name, exact: true });
    const label = (name: string, scope: Scope = page) =>
        scope.getByLabel(new RegExp(`^${RegExp.escape(name)}\\s*\\*?$`));

    const dialog = page.getByRole("dialog");
    const main = page.getByRole("main");

    async function confirm(title: string) {
        const prompt = page.getByRole("alertdialog", { name: title, exact: true });
        await button("Confirm with passkey", prompt).click();
    }

    const mobile = async () => {
        await page.setViewportSize({ width: 375, height: 780 });
        await expect
            .poll(() =>
                page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
            )
            .toBeLessThanOrEqual(1);

        await page.setViewportSize({ width: 1280, height: 820 });
    };

    try {
        await page.goto(`/login?destination=${encodeURIComponent(`${root}/releases/new`)}`);
        await page.getByRole("button", { name: /GitHub/ }).click();
        await expect(
            main
                .getByText("No channels are set to build on demand.")
                .or(main.getByText(/manual.*channel|channel.*manual/i))
                .first(),
        ).toBeVisible();

        await enrollTestPasskey(page, "en-US");

        await page.goto(`${root}/repositories/apt/settings`);
        await label("Allowed package names").fill("one-desktop, test");
        await label("Component").fill("main");

        await mobile();
        await button("Save configuration").click();
        await expect(page.getByText("APT settings saved")).toBeVisible();

        await page.goto(`${root}/repositories/rpm/settings`);
        await expect(label("Component")).toHaveCount(0);
        await expect(label("Allowed package names")).toHaveValue("");

        await label("Allowed package names").fill("two-desktop");
        await button("Save configuration").click();
        await expect(page.getByText("RPM settings saved")).toBeVisible();

        const sudoPrompt = page.getByRole("alertdialog", {
            name: "Confirm access to enter sudo mode",
        });
        const criticalPrompt = page.getByRole("alertdialog", { name: "Confirm changes" });
        await page.goto(`${root}/repositories/rpm/settings`);
        await button("Require RPM package signatures").click();
        await button("Save configuration").click();
        await expect(sudoPrompt.locator("dt")).toHaveText(["Require RPM package signatures"]);
        await expect(sudoPrompt.locator("dd")).toHaveText("Enabled → Disabled");
        await button("Cancel", sudoPrompt).click();

        await page.goto(`${root}/repositories/apt/settings`);
        await expect(label("Allowed package names")).toHaveValue("one-desktop\ntest");

        await page.goto(`${root}/sparkle?tab=settings`);
        await expect(page.getByRole("checkbox", { name: "Enable Sparkle Appcast" })).toBeChecked();

        await label("Bundle identifier").fill("org.example.desktop");
        await label("Feed description").fill("Stable desktop builds");
        await label("Download base URL").fill("https://cdn.example.org/updates");
        await button("Save configuration").click();
        await expect(page.getByText("Sparkle configuration saved")).toBeVisible();

        await page.goto(`${root}/settings/signing-keys`);
        const ed = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "der" });
        const ml = generateKeyPairSync("ml-dsa-87").publicKey.export({
            type: "spki",
            format: "der",
        });
        const rsa = generateKeyPairSync("rsa", { modulusLength: 4096 }).publicKey.export({
            type: "spki",
            format: "der",
        });

        async function registerKey(i: number, bytes: Buffer) {
            await page.goto(`${root}/settings/signing-keys`);
            await button("Register public key", main).click();
            await dialog
                .getByLabel("Usage")
                .selectOption(i === 0 ? "sparkle_archive" : "sparkle_feed");

            if (i === 2) {
                await button("RSA-4096", dialog).click();
            }

            await dialog.locator("textarea").fill(bytes.toString("base64"));
            await label("Signer token SHA-256 digest", dialog).fill(
                createHash("sha256").update(`token-fixture-${i}`).digest("hex"),
            );
            await button("Register", dialog).click();
            await expect(criticalPrompt.locator("dd")).toHaveText(
                createHash("sha256").update(bytes).digest("hex"),
            );
            await confirm("Confirm changes");
            await expect(page.getByText("Signing public key registered")).toBeVisible();
        }

        for (const [i, bytes] of [ed.subarray(-32), ml, rsa].entries()) {
            await registerKey(i, bytes);
        }

        await mobile();

        await db.query(`
            WITH org AS (
                INSERT INTO organizations(slug, name) VALUES ('other', 'Other organization') RETURNING id
            )
            INSERT INTO memberships(organization_id,identity_id,role)
            SELECT org.id, identities.id, 'owner' FROM org CROSS JOIN identities WHERE github_id = 71`);

        async function selectRepository() {
            const reads: string[] = [];
            function record(request: Request) {
                const path = new URL(request.url()).pathname;
                if (request.method() === "GET" && /\/(release-settings|repositories)$/.test(path)) {
                    reads.push(path);
                }
            }

            const catalog = [
                `/control/projects/${project.id}/release-settings`,
                `/control/projects/${project.id}/repositories`,
            ];

            page.on("request", record);
            try {
                await page.goto(`${root}/settings/repository`);
                await expect(button("Refresh")).toBeEnabled();
                assert.deepEqual(reads, catalog);

                await button("Refresh").click();
                await expect(button("Refresh")).toBeEnabled();
                assert.deepEqual(reads, [...catalog, ...catalog]);
            } finally {
                page.off("request", record);
            }

            await label("Repository").selectOption("sample/project");
            await expect(label("Protected branch")).toHaveValue("dev");
            await label("Enable GitHub Releases").check();
        }

        await selectRepository();
        const resume = Promise.withResolvers<void>();
        await page.route(
            "**/repositories",
            async (route) => {
                const response = await route.fetch();
                await resume.promise;
                await route.fulfill({ response });
            },
            { times: 1 },
        );

        const inspection = page.waitForRequest(
            (r) => r.method() === "POST" && r.url().endsWith("/repositories"),
        );
        await button("Connect and import").click();
        const request = await inspection;
        const cancelled = page.waitForEvent("requestfailed", (r) => r === request);
        try {
            await button("Switch organization").click();
            await page.getByRole("menuitem", { name: /Other organization/ }).click();
            await expect(button("Switch organization")).toContainText("Other organization");
        } finally {
            resume.resolve();
        }
        await cancelled;
        await expect(sudoPrompt).toHaveCount(0);
        assert.equal((await db.query("SELECT 1 FROM release_sources")).rowCount, 0);

        await selectRepository();
        await button("Connect and import").click();
        await confirm("Confirm access to enter sudo mode");
        await expect(main.getByText("build.yml", { exact: true })).toBeVisible();
        await button("User menu").click();
        await page.getByRole("menuitem", { name: /Exit sudo mode/ }).click();
        await expect(page.getByText("You exited sudo mode for this organization.")).toBeVisible();

        await mobile();

        await expect(button("Reimport configuration")).toBeEnabled();
        await page.route(
            "**/repositories",
            async (route) => {
                const response = await route.fetch();
                const profile = await response.json();
                profile.workflows["build.yml"] = createHash("sha256")
                    .update("changed workflow")
                    .digest("hex");
                await route.fulfill({ response, json: profile });
            },
            { times: 1 },
        );
        await button("Reimport configuration").click();
        await expect(sudoPrompt.locator("dt")).toHaveText(["Modified workflow files"]);
        await expect(sudoPrompt.locator("dd")).toHaveText("build.yml");

        const other = await context.newPage();
        await other.goto(root);
        const before = other.waitForResponse((response) => response.url().endsWith("/sudo"));
        await button("User menu", other).click();
        assert.equal((await (await before).json()).remainingSeconds, 0);
        const exit = other.getByRole("menuitem", { name: /Exit sudo mode/ });
        await expect(exit).toHaveCount(0);
        await confirm("Confirm access to enter sudo mode");
        await expect(main.getByText(/The repository changed during verification/)).toBeVisible();
        await expect(exit).toBeVisible();
        await exit.click();
        await expect(other.getByText("You exited sudo mode for this organization.")).toBeVisible();
        await other.close();
        await page.bringToFront();

        await page.goto(`${root}/channels`);

        const configure = async (channel: string, keys: SigningKey[]) => {
            await page.goto(`${root}/channels`);
            await link(channel, main).click();
            await main.locator('a[href$="?tab=settings"]').first().click();
            const signing = main.locator("#signing");

            if (channel === "Nightly") {
                await expect(label("Five-field cron schedule")).toHaveValue("0 0 * * *");
                await expect(label("Create a GitHub release")).toHaveCount(0);

                await label("Five-field cron schedule").fill("0 4 * * *");
            } else {
                await expect(main.locator('input[name="target"]:checked')).toHaveCount(6);

                await main.getByRole("checkbox", { name: "Sparkle", exact: true }).check();
                await button("Create and add this device", main).click();
                await expect(button("Create and add this device", main)).toHaveCount(0);
            }

            for (const k of keys) {
                await signing.locator(`textarea[name="${k.algorithm}"]`).fill(k.spkiBase64);
                await signing.locator(`input[name="${k.algorithm}-hash"]`).fill(k.tokenDigest);
            }

            await mobile();
            await button("Save channel settings").click();
            await expect(criticalPrompt).toContainText("Key epoch");
            for (const key of keys) {
                await expect(criticalPrompt).toContainText(
                    createHash("sha256")
                        .update(Buffer.from(key.spkiBase64, "base64"))
                        .digest("hex"),
                );
                await expect(criticalPrompt).not.toContainText(key.tokenDigest);
            }
            if (channel === "Release") {
                await expect(
                    criticalPrompt.locator("dd").filter({ hasText: "GitHub #71" }),
                ).toHaveText(/GitHub #71 \([a-f0-9]{64}\)/);
            }
            await mobile();
            await confirm("Confirm changes");
            await expect(page.getByText("Channel settings saved")).toBeVisible();
        };

        const { APIV3_PUBLIC_KEYS } = process.env;
        assert.ok(APIV3_PUBLIC_KEYS);
        const keys: SigningKey[] = JSON.parse(APIV3_PUBLIC_KEYS);

        const nightlyKeys = keys.map((k, i) => ({
            algorithm: k.algorithm,
            spkiBase64: (i
                ? generateKeyPairSync("rsa", { modulusLength: 4096 })
                : generateKeyPairSync("ml-dsa-87")
            ).publicKey
                .export({ type: "spki", format: "der" })
                .toString("base64"),
            tokenDigest: createHash("sha256").update(`nightly-token-${i}`).digest("hex"),
        }));

        await configure("Nightly", nightlyKeys);
        await configure("Release", keys);

        await page.goto(`${root}/channels`);
        await link("Release", main).click();
        await main.locator('a[href$="?tab=settings"]').first().click();
        await main.locator('input[name="renewHours"]').fill("10");
        await button("Save channel settings").click();
        await expect(sudoPrompt.locator("dt")).toHaveText(["Renewal lead time (hours)"]);
        await expect(sudoPrompt.locator("dd")).toHaveText("12 → 10");
        await button("Cancel", sudoPrompt).click();

        await page.goto(`${root}/settings/repository`);
        const warning = main.getByText(/Reimporting will disable these channels/);
        await expect(warning).toContainText("Nightly");
        await expect(warning).toContainText("Release");
        await expect(main.getByText(/Scheduled builds will stop/)).toBeVisible();
        await mobile();
        await button("Reimport configuration").click();
        await expect(sudoPrompt.locator("dt")).toHaveText(["Channels to disable"]);
        await expect(sudoPrompt.locator("dd")).toContainText("Nightly");
        await expect(sudoPrompt.locator("dd")).toContainText("Release");
        await button("Cancel", sudoPrompt).click();

        await page.goto(`${root}/settings/signing-keys`);
        await button("Export policies").click();
        await dialog
            .locator('input[type="date"]')
            .fill(new Date(Date.now() + 86400000 * 30).toISOString().slice(0, 10));

        const download = page.waitForEvent("download", { timeout: 5000 });
        await button("Download policy JSON", dialog).click();
        const policy = await readFile(await (await download).path());

        const payloadType = "application/vnd.apiv3.channel-policy.v1+json";
        const input = Buffer.concat([
            Buffer.from(`DSSEv1 ${payloadType.length} ${payloadType} ${policy.length} `),
            policy,
        ]);

        const pair = [
            generateKeyPairSync("ml-dsa-87"),
            generateKeyPairSync("rsa", { modulusLength: 4096 }),
        ];

        const roots = pair.map(({ publicKey }, i) => {
            const spki = publicKey.export({ format: "der", type: "spki" });

            return {
                algorithm: i ? "rsa-4096-pss-sha512" : "ml-dsa-87",
                keyid: createHash("sha256").update(spki).digest("hex"),
                spkiBase64: spki.toString("base64"),
            };
        });

        const signatures = pair.map(({ privateKey }, i) => ({
            keyid: roots[i].keyid,
            sig: sign(
                i ? "sha512" : null,
                input,
                i
                    ? { key: privateKey, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 64 }
                    : privateKey,
            ).toString("base64"),
        }));

        const bundle = {
            roots,
            delegation: { payloadType, payload: policy.toString("base64"), signatures },
        };

        await button("Register authorization").click();
        await label("ML-DSA-87 root fingerprint", dialog).fill(roots[0].keyid);
        await label("RSA-4096 root fingerprint", dialog).fill(roots[1].keyid);
        await dialog.locator("input[type=file]").setInputFiles({
            name: "delegation.json",
            mimeType: "application/json",
            buffer: Buffer.from(JSON.stringify(bundle)),
        });
        await button("Verify and register", dialog).click();
        await confirm("Confirm changes");
        await expect(page.getByText("Update authorization registered")).toBeVisible();

        const scopeFile = page.waitForEvent("download", { timeout: 5000 });
        await link("Download signer configuration", main).last().click();
        const scope = JSON.parse(await readFile(await (await scopeFile).path(), "utf8"));

        assert.equal(scope.approved_devices.length, 1);
        assert.equal(scope.delivery.keys.length, 3);
        assert.equal(
            scope.delivery.settings.sparkle.enclosureBaseUrl,
            "https://cdn.example.org/updates",
        );
        assert.equal(scope.delivery.settings.apt, null);

        await page.goto(`${root}/releases`);
        const sudo = page.waitForResponse((response) => response.url().endsWith("/sudo"));
        await button("User menu").click();
        assert.equal((await (await sudo).json()).remainingSeconds, 0);
        await expect(page.getByRole("menuitem", { name: /Exit sudo mode/ })).toHaveCount(0);
        await page.keyboard.press("Escape");
        const selectedId = (
            await db.query("SELECT id FROM channels WHERE project_id=$1 AND name='Release'", [
                project.id,
            ])
        ).rows[0].id;
        const gate = Promise.withResolvers<void>();
        const started = page.waitForRequest(
            (request) =>
                new URL(request.url()).pathname.endsWith("/plans")
                && new URL(request.url()).searchParams.get("channel") === selectedId,
        );
        await page.route(
            "**/control/projects/*/plans?*",
            async (route) => {
                await gate.promise;
                await route.continue();
            },
            { times: 1 },
        );
        try {
            await label("Release channel").selectOption(selectedId);
            await started;
            await expect(label("Release channel")).toHaveValue(selectedId);
            const create = link("Publish a new release", main);
            await expect(create).toHaveAttribute(
                "href",
                `${root}/releases/new?channel=${selectedId}&filterChannel=${selectedId}`,
            );
            await create.click();
            await expect(label("Release channel")).toHaveValue(selectedId);
        } finally {
            gate.resolve();
        }
        await label("Version").fill("2.15.2");
        await label("Update description").fill("Faster startup & fewer downloads");
        await page.locator("#release-notes").fill("## Runtime\n\n- Startup");
        let initialSaves = 0;
        const writes = (request: Request) => {
            if (
                request.method() === "POST"
                && new URL(request.url()).pathname.endsWith("/drafts")
            ) {
                initialSaves++;
            }
        };
        page.on("request", writes);
        await page.route(
            "**/control/projects/*/drafts",
            async (route) => {
                const response = await route.fetch();
                assert.ok(response.ok());
                await route.fulfill({ status: 200, contentType: "application/json", body: "{" });
            },
            { times: 1 },
        );
        const proposal = "**/control/projects/*/proposals";
        const waiting = page.waitForRequest(proposal);
        const respond = Promise.withResolvers<void>();
        await page.route(
            proposal,
            async (route) => {
                await respond.promise;
                await route.fulfill({ status: 409, json: { code: "ROW_VERSION_CONFLICT" } });
            },
            { times: 1 },
        );
        try {
            await button("Publish release").click();
            await waiting;
            page.off("request", writes);
            assert.equal(initialSaves, 1);
            await expect(page).toHaveURL((url) => url.searchParams.has("draft"));
            await expect(button("Save draft")).toBeDisabled();
            await expect(label("Version")).toHaveValue("2.15.2");
        } finally {
            respond.resolve();
        }
        await expect(
            page.getByText(
                "This record was modified by someone else. Please refresh and try again.",
            ),
        ).toBeVisible();
        await expect(button("Publish release")).toBeEnabled();
        await page.route("**/control/projects/*/drafts", (route) => route.abort("failed"), {
            times: 1,
        });
        await page.route(
            "**/control/projects/*/drafts/*",
            (route) => route.fulfill({ status: 204 }),
            { times: 1 },
        );
        await button("Save draft").click();
        await expect(page.getByText("Request failed. Please try again.")).toBeVisible();
        await expect(label("Version")).toHaveValue("2.15.2");
        await button("Save draft").click();
        await expect(page.getByText("Draft saved")).toBeVisible();

        const draftReads: string[] = [];
        const draftRequest = (request: Request) => {
            const path = new URL(request.url()).pathname;
            if (request.method() === "GET" && /\/(?:drafts\/[^/]+|plans)$/.test(path)) {
                draftReads.push(path);
            }
        };
        const draftId = new URL(page.url()).searchParams.get("draft");
        assert.ok(draftId);
        page.on("request", draftRequest);
        await page.reload();
        await expect(label("Update description")).toHaveValue("Faster startup & fewer downloads");

        page.off("request", draftRequest);
        assert.deepEqual(draftReads, [`/control/projects/${project.id}/drafts/${draftId}`]);
        await label("Version").fill("2.15.3");

        await mobile();
        await button("Publish release").click();
        await expect(main.getByRole("heading", { level: 1 })).toContainText("2.15.3");
        await expect(main.getByRole("heading", { name: "Runtime" })).toBeVisible();

        const {
            rows: [plan],
        } = await db.query("SELECT state,approval FROM release_plans");
        assert.equal(plan.state, "queued");

        const detail = `/control/projects/${project.id}/plans/${new URL(page.url()).pathname.split("/").pop()}`;
        const reads: string[] = [];
        const record = (request: Request) => {
            const path = new URL(request.url()).pathname;
            if (request.method() === "GET" && path.startsWith("/control/")) {
                reads.push(path);
            }
        };

        page.on("request", record);
        await page.waitForResponse((response) => new URL(response.url()).pathname === detail, {
            timeout: 15000,
        });
        page.off("request", record);
        assert.deepEqual(reads, [detail]);

        const approval = JSON.parse(plan.approval.toString());
        assert.equal(approval.snapshot.policy.targets.length, 6);
        assert.deepEqual(approval.snapshot.delivery, scope.delivery);
        assert.match(approval.changes, /<summary>Faster startup &amp; fewer downloads<\/summary>/);
        assert.equal((await db.query("SELECT * FROM release_drafts")).rowCount, 0);

        await db.query(
            "UPDATE release_plans SET state='uncertain',failure_stage='signing',error_code='LEASE_EXPIRED' WHERE state='queued'",
        );
        await page.clock.install();
        await page.reload();

        const status = main.getByRole("heading", { level: 1 }).getByRole("status");
        await expect(status).toHaveText("Failed");
        await expect(button("Retry original commit", main)).toBeVisible();
        await expect(main.getByText(/Another release is in progress/)).toHaveCount(0);

        await db.query("UPDATE release_plans SET state='failed' WHERE state='uncertain'");
        const [settings] = await Promise.all([
            page.waitForResponse(
                (response) =>
                    new URL(response.url()).pathname
                    === `/control/projects/${project.id}/release-settings`,
            ),
            page.clock.fastForward(11_000),
        ]);
        assert.equal(settings.status(), 200);
        await expect(button("Retry original commit", main)).toBeVisible();
        await expect(main.getByText(/Another release is in progress/)).toHaveCount(0);

        await db.query(
            "UPDATE release_plans SET state='queued',failure_stage=NULL,error_code=NULL WHERE state='failed'",
        );
        await page.reload();
        await expect(status).toHaveText("Queued");

        await mobile();
        await button("Cancel release").click();
        await button("Cancel release", page.getByRole("alertdialog")).click();
        await expect(main.getByText("Cancelled", { exact: true }).first()).toBeVisible();
        assert.equal(
            (await db.query("SELECT state FROM release_plans")).rows[0].state,
            "cancelled",
        );

        const replacement = generateKeyPairSync("ml-dsa-87").publicKey.export({
            type: "spki",
            format: "der",
        });
        await registerKey(3, replacement);
        await expect(main.getByText(/Sparkle feed keys changed/)).toBeVisible();
        await expect(button("Export policies")).toBeDisabled();
        await expect(button("Register authorization")).toBeDisabled();
        await mobile();
        await link("Release", main).click();
        await expect(main.getByText(/Increase this version to authorize/)).toBeVisible();
        await main.locator('input[name="policyVersion"]').fill("2");
        await button("Save channel settings").click();
        await confirm("Confirm access to enter sudo mode");
        await expect(page.getByText("Channel settings saved")).toBeVisible();
        await page.goto(`${root}/settings/signing-keys`);
        await expect(button("Export policies")).toBeEnabled();
        await expect(button("Register authorization")).toBeEnabled();

        for (const operation of ["drafts", "delegation"]) {
            const expired = await context.newPage();
            expired.setDefaultTimeout(8000);
            const path = operation === "drafts" ? "/releases/new" : "/settings/signing-keys";
            await expired.route(
                `**/control/projects/*/${operation}`,
                (route) => route.fulfill({ status: 401, json: { code: "UNAUTHENTICATED" } }),
                { times: 1 },
            );
            await expired.goto(root + path);
            if (operation === "drafts") {
                await label("Version", expired).fill("2.15.4");
                await button("Save draft", expired).click();
            } else {
                await button("Export policies", expired).click();
                await expired
                    .locator('input[type="date"]')
                    .fill(new Date(Date.now() + 86400000 * 30).toISOString().slice(0, 10));
                await button("Download policy JSON", expired).click();
            }
            await expect(expired).toHaveURL(
                (url) =>
                    url.pathname === "/login"
                    && url.searchParams.get("destination") === root + path,
            );
            await expired.close();
        }

        await db.query(
            "UPDATE memberships SET role='maintainer' WHERE identity_id=(SELECT id FROM identities WHERE github_id=71)",
        );
        await page.goto(`${root}/channels`);
        await link("Release", main).click();
        await main.locator('a[href$="?tab=settings"]').first().click();
        const targets = await db.query(
            "SELECT platform,arch,package_format FROM project_targets WHERE project_id=$1 AND delivery='direct'",
            [project.id],
        );
        assert.equal(targets.rowCount, 6);
        for (const { platform, arch, package_format } of targets.rows) {
            await expect(main).toContainText([platform, arch, package_format].join(" "));
        }
        await expect(button("Save channel settings", main)).toHaveCount(0);
        assert.deepEqual(errors, []);
    } catch (error) {
        const content = await page
            .locator("body")
            .innerText({ timeout: 1000 })
            .catch(() => "");

        console.error(errors, content.slice(-1280));
        throw error;
    }
});
