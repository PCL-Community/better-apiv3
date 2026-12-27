import { expect, test } from "@playwright/test";

const project =
    "/admin/organizations/eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee/projects/ffffffff-ffff-4fff-8fff-ffffffffffff";
const path = project + "/settings/repository";

test(
    "guides an owner without an App and links to the selected branch when the descriptor is absent",
    async ({
               page,
           }) => {
        let installed = false;
        let body: unknown;
        await page.route("**/automation/repository", async (route) => {
            if (route.request().method() === "PUT") {
                body = route.request().postDataJSON();
                return route.fulfill({
                    status: 409,
                    json: { code: "BUILD_DESCRIPTOR_MISSING", title: "Missing", status: 409 },
                });
            }
            return route.fulfill({
                json: {
                    apps: installed
                        ? { build: "demo-build", release: "demo-release" }
                        : null,
                    options: installed
                        ? [{ repository: "example/demo", repositoryId: 125, defaultBranch: "main" }]
                        : [],
                    profile: null,
                    truncated: false,
                },
            });
        });
        await page.route("**/automation/repository/branches?*", (route) =>
            route.fulfill({ json: { branches: ["main", "dev"], truncated: false } }),
        );
        await page.goto(path);
        await expect(page.getByRole("link", { name: "创建 GitHub App" })).toHaveAttribute(
            "href",
            "https://github.com/settings/apps/new",
        );
        await page.getByText("配置 GitHub App（实例管理员）", { exact: true }).click();
        await expect(page.getByText("AUTOMATION_GITHUB_APPS_FILE=", { exact: false }))
            .toBeVisible();
        installed = true;
        await page.getByRole("button", { name: "刷新", exact: true }).click();
        await expect(page.getByRole("link", { name: "授权其他仓库" })).toHaveAttribute(
            "href",
            "https://github.com/apps/demo-build/installations/new",
        );
        await page.getByRole("combobox", { name: "受保护分支" }).selectOption("dev");
        await page.getByRole("checkbox", { name: "启用 GitHub Releases" }).check();
        await expect(page.getByRole("link", { name: "安装发布 App" })).toHaveAttribute(
            "href",
            "https://github.com/apps/demo-release/installations/new",
        );
        await page.getByRole("button", { name: "关联并导入" }).click();
        const failure = page.getByRole("alert").filter({ hasText: ".apiv3/release.yml" });
        await expect(failure).toBeFocused();
        await expect(failure.getByRole("link", { name: "在 GitHub 新建 .apiv3/release.yml" }))
            .toHaveAttribute(
                "href",
                /example\/demo\/new\/dev\?filename=.apiv3%2Frelease.yml/,
            );
        expect(body).toEqual({ repository: "example/demo", ref: "dev", github: true });
    },
);

test("reveals truncated repository names without widening the mobile page", async ({ page }) => {
    const short = "demo/toolkit";
    const long = "development-and-packaging-team/" + "desktop-".repeat(9) + "launcher";
    await page.setViewportSize({ width: 320, height: 720 });
    await page.route("**/automation/repository", (route) =>
        route.fulfill({
            json: {
                apps: { build: "example-app" },
                options: [short, long].map((repository, i) => (
                    {
                        repository,
                        repositoryId: i + 1,
                        defaultBranch: "main",
                    }
                )),
                profile: null,
                truncated: false,
            },
        }),
    );
    await page.route("**/automation/repository/branches?*", (route) =>
        route.fulfill({ json: { branches: ["main"], truncated: false } }),
    );
    await page.goto(path);
    const list = page.getByRole("combobox", { name: "代码仓库" });
    const caption = (name: string) =>
        page.locator("span:visible").and(page.getByText(name, { exact: true }));
    await list.selectOption(long);
    await expect(caption(long)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth))
        .toBeLessThanOrEqual(320);
    await list.selectOption(short);
    await expect(caption(short)).toHaveCount(0);
});
