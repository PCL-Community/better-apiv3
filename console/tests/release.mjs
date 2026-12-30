import { chromium, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { constants, createHash, generateKeyPairSync, sign } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import pg from "pg";

const { BASE_URL, APIV3_DATABASE_URL, APIV3_PUBLIC_KEYS } = process.env;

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

    const page = await browser.newPage({ baseURL: BASE_URL, locale: "en-US" });
    page.setDefaultTimeout(8000);

    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("response", (response) => {
        if (response.status() >= 400) {
            console.error(response.status(), new URL(response.url()).pathname);
        }
    });

    const button = (name, scope = page) => scope.getByRole("button", { name, exact: true });
    const link = (name, scope = page) => scope.getByRole("link", { name, exact: true });
    const label = (name, scope = page) =>
        scope.getByLabel(new RegExp(`^${RegExp.escape(name)}\\s*\\*?$`));

    const dialog = page.getByRole("dialog");
    const main = page.getByRole("main");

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

        for (const [i, bytes] of [ed.subarray(-32), ml, rsa].entries()) {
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
            await expect(page.getByText("Signing public key registered")).toBeVisible();
        }

        await mobile();

        await page.goto(`${root}/settings/repository`);
        await label("Repository").selectOption("sample/project");
        await expect(label("Protected branch")).toHaveValue("dev");

        await label("Enable GitHub Releases").check();
        await button("Connect and import").click();
        await expect(main.getByText("build.yml", { exact: true })).toBeVisible();

        await mobile();

        await page.goto(`${root}/channels`);

        const configure = async (channel, keys) => {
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
            await expect(page.getByText("Channel settings saved")).toBeVisible();
        };

        const keys = JSON.parse(APIV3_PUBLIC_KEYS);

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
        await link("Publish a new release", main).click();
        await label("Version").fill("2.15.2");
        await label("Update description").fill("Faster startup & fewer downloads");
        await page.locator("#release-notes").fill("## Runtime\n\n- Startup");
        await button("Save draft").click();
        await expect(page.getByText("Draft saved")).toBeVisible();

        await page.reload();
        await expect(label("Update description")).toHaveValue("Faster startup & fewer downloads");

        await label("Version").fill("2.15.3");

        await mobile();
        await button("Publish release").click();
        await expect(main.getByRole("heading", { level: 1 })).toContainText("2.15.3");
        await expect(main.getByRole("heading", { name: "Runtime" })).toBeVisible();

        const {
            rows: [plan],
        } = await db.query("SELECT state,approval FROM release_plans");
        assert.equal(plan.state, "queued");

        const approval = JSON.parse(plan.approval.toString());
        assert.equal(approval.snapshot.policy.targets.length, 6);
        assert.deepEqual(approval.snapshot.delivery, scope.delivery);
        assert.match(approval.changes, /<summary>Faster startup &amp; fewer downloads<\/summary>/);
        assert.equal((await db.query("SELECT * FROM release_drafts")).rowCount, 0);

        await mobile();
        await button("Cancel release").click();
        await button("Cancel release", page.getByRole("alertdialog")).click();
        await expect(main.getByText("Cancelled", { exact: true }).first()).toBeVisible();
        assert.equal(
            (await db.query("SELECT state FROM release_plans")).rows[0].state,
            "cancelled",
        );

        assert.deepEqual(errors, []);
    } catch (error) {
        const context = await page
            .locator("body")
            .innerText({ timeout: 1000 })
            .catch(() => "");

        console.error(errors, context.slice(-1280));
        throw error;
    }
});
