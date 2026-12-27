import { expect, test } from "@playwright/test";

const org = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const project = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const path = `/admin/organizations/${org}/projects/${project}/repositories`;
const api = `/api/v3/organizations/${org}/projects/${project}`;
const channel = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

test("keeps APT settings and client instructions in sync", async ({ page }) => {
    await page.goto(path + "/apt");
    await expect(page.getByRole("heading", { name: "APT 软件源", level: 1 })).toBeVisible();
    const tabs = page.getByRole("navigation", { name: "软件源视图" });
    await expect(tabs.getByRole("link")).toHaveText(["概览", "安装包", "快照"]);
    const apt = page.getByRole("link", { name: /配置 APT 软件源|APT 设置/ });
    await apt.click();
    await expect(page).toHaveURL(path + "/apt/settings");
    await expect(page.getByRole("heading", { name: "APT 仓库配置" })).toBeVisible();
    await page.getByLabel("允许的软件包名").fill("pcl-ce\npcl-beta");
    const component = page.getByLabel("组件");
    const next = await component.inputValue() === "testing"
        ? "main"
        : "testing";
    const save = page.getByRole("button", { name: "保存配置" });
    await component.fill("invalid component");
    await expect(save).toBeDisabled();
    await component.fill(next);
    const saved = page.waitForResponse(response => response.url()
                                                       .endsWith("/repositories/configs/apt")
                                                   && response.request().method() === "PUT");
    await save.click();
    expect((
        await saved
    ).ok()).toBeTruthy();
    await expect(page).toHaveURL(path + "/apt");
    await expect(page.getByRole("link", { name: "查看构建来源" }))
        .toHaveAttribute("href", path.replace(/repositories$/, "settings/repository"));
    await expect(page.getByRole("button", { name: "客户端配置" })).toBeVisible();
    await apt.click();
    await expect(page).toHaveURL(path + "/apt/settings");
    await page.reload();
    await expect(component).toHaveValue(next);
    await page.goBack();
    await page.getByRole("button", { name: "客户端配置" }).click();
    const client = page.getByRole("dialog", { name: "APT 客户端配置" });
    await client.getByLabel("频道", { exact: true }).selectOption(channel);
    await expect(client).toContainText(`Components: ${next}`);
    await expect(client).toContainText("Suites: stable");
    await expect(client.locator("pre").filter({ hasText: "Types: deb" })).not.toContainText("curl");
    await expect(client.locator("pre").filter({ hasText: "curl" })).toContainText("/deb/key.gpg");
    await expect(client).toContainText("仅供预览");
    await expect(client).not.toContainText("/rpm/");
});

test(
    "keeps RPM configuration independent of list filters and guards unsaved changes",
    async ({ page }) => {
        await page.goto(path + "/rpm?tab=packages&q=example&channel=" + channel);
        await page.getByRole("navigation", { name: "软件源视图" })
            .getByRole("link", { name: "概览" })
            .click();
        const overview = path + "/rpm?channel=" + channel;
        await expect(page).toHaveURL(overview);
        const rpm = page.getByRole("link", { name: /配置 RPM 软件源|RPM 设置/ });
        await rpm.click();
        await expect(page).toHaveURL(path + "/rpm/settings?channel=" + channel);
        await page.reload();
        await expect(page.getByRole("heading", { level: 1, name: "RPM 仓库配置" })).toBeVisible();
        const sidebar = page.getByRole("navigation", { name: "项目导航" });
        await expect(sidebar.getByRole("link", { name: "RPM", exact: true }))
            .toHaveAttribute("aria-current", "page");
        await expect(page.getByLabel("组件", { exact: true })).toHaveCount(0);
        const names = page.getByLabel("允许的软件包名");
        const nextName = await names.inputValue() === "pcl-ce"
            ? "pcl-beta"
            : "pcl-ce";
        await names.fill("another-rpm");
        await page.getByRole("button", { name: "取消" }).click();
        await page.getByRole("alertdialog").getByRole("button", { name: "继续编辑" }).click();
        await expect(names).toHaveValue("another-rpm");
        await names.fill(nextName);
        const save = page.waitForResponse(response => response.url()
                                                          .endsWith("/repositories/configs/rpm")
                                                      && response.request().method() === "PUT");
        await page.getByRole("button", { name: "保存配置" }).click();
        expect((
            await save
        ).ok()).toBeTruthy();
        await expect(page).toHaveURL(overview);
        await page.getByRole("button", { name: "客户端配置" }).click();
        const client = page.getByRole("dialog", { name: "RPM 客户端配置" });
        await expect(client).toContainText("/rpm/stable/$basearch/");
        await expect(client).not.toContainText("Suites:");
        await page.keyboard.press("Escape");
        await rpm.click();
        await expect(page).toHaveURL(path + "/rpm/settings?channel=" + channel);
        await expect(names).toHaveValue(nextName);
        await page.goBack();
        await expect(page).toHaveURL(overview);
        await page.goForward();
        await expect(page.getByRole("heading", { level: 1, name: "RPM 仓库配置" })).toBeVisible();
    },
);

test("does not advertise a stale APT index as active", async ({ page, baseURL }) => {
    const result = await page.request.put(api + "/repositories/configs/apt", {
        headers: { origin: new URL(baseURL!).origin, "sec-fetch-site": "same-origin" },
        data: { enabled: true, allowedPackageNames: ["pcl-ce"], aptComponent: "main" },
    });
    expect(result.ok()).toBeTruthy();
    const pointer = {
        channelId: channel, format: "apt", repoArchKey: "__all__", aptComponent: "old",
        publicationId: "6d5a2648-203d-4f58-b946-d4878b319063", updatedAt: new Date().toISOString(),
        publication: {
            publicationSequence: 3,
            state: "verified",
            validUntil: "2100-01-01T00:00:00Z",
        },
    };
    await page.route(
        "**/repositories/channels/*/pointers",
        route => route.fulfill({ json: { items: [pointer] } }),
    );
    await page.goto(path + "/apt");
    await expect(page.getByText(/组件已变更/)).toBeVisible();
    const refresh = page.getByRole("button", { name: "刷新" });
    pointer.aptComponent = "main";
    pointer.publication.validUntil = "2001-01-01T00:00:00Z";
    await refresh.click();
    await expect(page.getByText(/快照已过期/)).toBeVisible();
    pointer.publication.validUntil = "2100-01-01T00:00:00Z";
    await refresh.click();
    await expect(page.getByText("APT #3", { exact: true })).toBeVisible();
    await expect(page.getByText(/快照已过期/)).toHaveCount(0);
});
