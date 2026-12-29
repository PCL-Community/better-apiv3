import { expect, test } from "@playwright/test";
import { createHash, generateKeyPairSync, randomUUID } from "node:crypto";

test("authorizes the current browser and exports only public channel policy", async ({ page }) => {
    test.setTimeout(120_000);
    const org = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    const project = "ffffffff-ffff-4fff-8fff-ffffffffffff";
    const projectPath = `/admin/organizations/${org}/projects/${project}`;
    await page.goto(`${projectPath}/channels`);
    await page.getByRole("link", { name: "设置", exact: true }).click();
    const dialog = page.getByRole("dialog");
    const target = page.locator('[name="target"]').first();
    await expect(target).toBeChecked();
    await target.uncheck();
    await page.getByRole("link", { name: "发布记录", exact: true }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "继续编辑" }).click();
    await expect(target).not.toBeChecked();
    await target.check();
    await page.getByRole("button", { name: "重命名" }).click();
    await dialog.getByLabel("显示名称").fill("重命名测试");
    await dialog.getByRole("button", { name: "取消" }).click();
    await expect(target).toBeChecked();
    await page.getByRole("link", { name: "签名", exact: true }).click();
    for (const [name, key] of [
        ["ml-dsa-87", generateKeyPairSync("ml-dsa-87").publicKey],
        ["rsa-4096-pss-sha512", generateKeyPairSync("rsa", { modulusLength: 4096 }).publicKey],
    ] as const) {
        const der = key.export({ format: "der", type: "spki" });
        await page.locator(`[name="${name}"]`).fill(der.toString("base64"));
        await page
            .locator(`[name="${name}-hash"]`)
            .fill(createHash("sha256").update(randomUUID()).digest("hex"));
    }
    await page.getByRole("link", { name: "授权", exact: true }).click();
    await page.getByRole("button", { name: "生成并添加本机公钥" }).click();
    await expect(page.locator("#access").getByText("本机设备")).toBeVisible();
    const saved = page.waitForResponse(
        (r) => r.request().method() === "PUT" && r.url().includes("/automation/"),
    );
    await page.getByRole("button", { name: "保存频道配置" }).click();
    expect((await saved).status()).toBe(200);
    await expect(page.getByText("手动触发", { exact: true })).toBeVisible();
    await page.reload();
    await page.getByRole("button", { name: "本机授权" }).click();
    await expect(dialog.getByText("稳定版", { exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "导出策略" }).click();
    const expires = new Date(Date.now() + 30 * 86400_000).toISOString().slice(0, 10);
    await page.getByLabel("策略到期日").fill(expires);
    const [download] = await Promise.all([
        page.waitForEvent("download"),
        page.getByRole("button", { name: "下载策略 JSON" }).click(),
    ]);
    const stream = await download.createReadStream();
    const contents = await stream.toArray();
    const policy = JSON.parse(Buffer.concat(contents).toString());
    expect(policy.policies).toHaveLength(1);
    expect(policy.policies[0]).toMatchObject({ channel: "stable", projectId: project, orgId: org });
    expect(policy.policies[0].keys).toHaveLength(2);
    expect(policy.policies[0]).not.toHaveProperty("signerTokenHashes");
    expect(policy.policies[0]).not.toHaveProperty("approvalKeys");
    await page.goto(`${projectPath}/channels/${policy.policies[0].channelId}?tab=settings`);
    await expect(page.getByText("查看或更换")).toHaveCount(2);
    await expect(page.getByText("example/app (main)")).toBeVisible();
    const commit = "a".repeat(40);
    const channelId = policy.policies[0].channelId;
    const settings = (await saved).request().postDataJSON();
    const proposals: string[] = [];
    await page.route("**/automation/*/source", (route) => route.fulfill({ json: { commit } }));
    await page.route("**/automation/*/propose", (route) => {
        const { version, changes, translations, id, draftRevision } = route
            .request()
            .postDataJSON();
        proposals.push(version);
        const now = Date.now();
        const approval = JSON.stringify({
            id,
            orgId: org,
            projectId: project,
            project: "pcl-ce",
            channelId,
            channel: "stable",
            repositoryId: settings.repositoryId,
            repository: settings.repository,
            ref: settings.ref,
            workflow: settings.workflow,
            commit,
            version,
            versionCode: 2,
            changes,
            policyVersion: settings.policyVersion,
            epoch: settings.epoch,
            mode: "manual",
            publishGithub: false,
            targets: [{ platform: "windows", arch: "x64", packageFormat: "portable" }],
            repositories: settings.repositories,
            sparkle: settings.sparkle,
            mirrors: settings.mirrors,
            translations,
            draftRevision,
            issuedAt: new Date(now).toISOString(),
            expiresAt: new Date(now + 7200000).toISOString(),
        });
        return route.fulfill({ json: { approval } });
    });
    await page.goto(`${projectPath}/releases/new?draft=99999999-9999-4999-8999-999999999999`);
    const version = page.getByLabel("版本号");
    const publish = page.getByRole("button", { name: "发布版本", exact: true });
    await version.fill("1.0.2");
    await expect(publish).toBeEnabled();
    await version.press("Enter");
    await version.fill("1.0.1");
    await page.getByRole("textbox", { name: "更新描述" }).fill("现在可以复制命令。");
    await page.getByRole("textbox", { name: "更新日志" }).fill("发布测试");
    expect(proposals).toEqual([]);
    const queued = page.waitForResponse((r) => r.url().endsWith("/publish"), { timeout: 12000 });
    await publish.click();
    expect((await queued).status()).toBe(200);
    expect(proposals).toEqual(["1.0.1"]);
    await expect(page).toHaveURL(/releases\/99999999-9999-4999-8999-999999999999/);
    await expect(page.getByRole("heading", { name: "发布进度" })).toBeVisible();
    await expect(page.getByText("现在可以复制命令。", { exact: true })).toBeVisible();
    await expect(page.getByText("发布测试", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "取消发布", exact: true }).click();
    const cancellation = page.getByRole("alertdialog");
    await cancellation.getByRole("button", { name: "继续发布", exact: true }).click();
    await expect(cancellation).toBeHidden();
    await page.getByRole("button", { name: "取消发布", exact: true }).click();
    await cancellation.getByRole("button", { name: "确认取消发布", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "已取消" })).toBeVisible();
    const progress = page
        .locator("section")
        .filter({ has: page.getByRole("heading", { name: "发布进度" }) });
    await expect(progress.getByText("未执行", { exact: true }).first()).toBeVisible();
    await expect(progress.getByText("等待中", { exact: true })).toHaveCount(0);
});

test("focuses the first missing field when saving from another section", async ({ page }) => {
    const org = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    const project = "ffffffff-ffff-4fff-8fff-ffffffffffff";
    const channel = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    await page.goto(
        `/admin/organizations/${org}/projects/${project}/channels/${channel}?tab=settings`,
    );
    const target = page.locator('[name="target"]').first();
    await target.uncheck();
    await page.getByRole("link", { name: "签名", exact: true }).click();
    await page.getByRole("button", { name: "保存频道配置" }).click();
    await expect(target).toBeFocused();
    await expect(page).toHaveURL(/#build$/);
});
