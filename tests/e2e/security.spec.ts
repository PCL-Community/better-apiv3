import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";

import { E2E_ORGANIZATION_ID, E2E_USER_ID } from "../../src/infrastructure/auth/e2e";
import { digest } from "../../src/modules/security/service";

test("checks the anonymous session and starts GitHub sign-in through Next.js", async ({
    request,
    baseURL,
}) => {
    const session = await request.get("/api/auth/get-session");
    expect(session.status()).toBe(200);
    expect(await session.json()).toBeNull();

    const result = await request.post("/api/auth/sign-in/social", {
        headers: { origin: new URL(baseURL!).origin },
        data: { provider: "github", callbackURL: "/admin", disableRedirect: true },
        maxRedirects: 0,
    });
    expect(result.status()).toBe(200);
    const destination = new URL((await result.json()).url);
    expect(destination.origin).toBe("https://github.com");
    expect(destination.pathname).toBe("/login/oauth/authorize");
});

test("registers and uses a passkey to confirm an organization access rule", async ({ page }) => {
    const connectionString = process.env.TEST_DATABASE_URL;
    if (
        !connectionString
        || !/(^|[_-])test([_-]|$)/i.test(new URL(connectionString).pathname.slice(1))
    ) {
        throw new Error("Isolated test database required");
    }
    const db = new Client({ connectionString });
    const code = randomUUID();
    const session = "e2e_session";
    const team = "passkey-" + randomUUID().slice(0, 8);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("WebAuthn.enable");
    await cdp.send("WebAuthn.addVirtualAuthenticator", {
        options: {
            protocol: "ctap2",
            transport: "internal",
            hasResidentKey: true,
            hasUserVerification: true,
            isUserVerified: true,
            automaticPresenceSimulation: true,
        },
    });
    await db.connect();
    try {
        await db.query(
            "INSERT INTO session(id,token,user_id,expires_at,updated_at) VALUES($1,$2,$3,now()+interval '1 hour',now())",
            [session, randomUUID(), E2E_USER_ID],
        );
        await db.query(
            "INSERT INTO passkey_enrollments(user_id, code_hash,expires_at) VALUES($1,$2,now()+interval '10 minutes')",
            [E2E_USER_ID, digest(E2E_USER_ID, code)],
        );
        await page.goto("/admin/security");
        await expect(page.getByText("当前设备", { exact: true })).toBeVisible();
        await page.getByRole("button", { name: "添加通行密钥" }).click();
        await page.getByLabel("一次性设置码").fill(code);
        await page.getByLabel("通行密钥名称").fill("E2E passkey");
        await page.getByRole("button", { name: "继续", exact: true }).click();
        await expect(page.getByText("E2E passkey", { exact: true })).toBeVisible();

        await page.goto(`/admin/organizations/${E2E_ORGANIZATION_ID}/access-rules`);
        await page.getByRole("button", { name: "新建规则" }).click();
        await page.getByLabel("组织 slug").fill("example");
        await page.getByLabel("Team slug").fill(team);
        await page.getByRole("button", { name: "创建规则" }).click();
        const confirmation = page.getByRole("alertdialog");
        await expect(confirmation).toContainText("example/" + team);
        await confirmation.getByRole("button", { name: "使用通行密钥确认" }).click();
        await expect(page.getByText("登录规则已添加")).toBeVisible();
        await expect(confirmation).toHaveCount(0);
        await expect(page.getByText("example/" + team, { exact: true })).toBeVisible();
    } finally {
        await db.query(
            "DELETE FROM access_rules WHERE organization_id=$1 AND github_team_slug=$2",
            [E2E_ORGANIZATION_ID, team],
        );
        await db.query("DELETE FROM passkeys WHERE user_id=$1 AND label=$2", [
            E2E_USER_ID,
            "E2E passkey",
        ]);
        await db.query("DELETE FROM passkey_enrollments WHERE user_id=$1 AND code_hash=$2", [
            E2E_USER_ID,
            digest(E2E_USER_ID, code),
        ]);
        await db.query("DELETE FROM session WHERE id=$1 AND user_id=$2", [session, E2E_USER_ID]);
        await db.end();
    }
});
