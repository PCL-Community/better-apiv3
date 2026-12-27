import { expect, test } from "@playwright/test";

const ORG_ID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const PROJECT_ID = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const SERVICE_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CHANNEL_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const ANNOUNCEMENT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const DRAFT_ID = "99999999-9999-4999-8999-999999999999";
const PROJECT = `/admin/organizations/${ORG_ID}/projects/${PROJECT_ID}`;

const routes = [
    { name: "organizations", path: "/admin", scope: "global" },
    { name: "organization", path: `/admin/organizations/${ORG_ID}`, scope: "org" },
    { name: "projects", path: `/admin/organizations/${ORG_ID}/projects`, scope: "org" },
    { name: "members", path: `/admin/organizations/${ORG_ID}/members`, scope: "org" },
    { name: "access-rules", path: `/admin/organizations/${ORG_ID}/access-rules`, scope: "org" },
    { name: "org-settings", path: `/admin/organizations/${ORG_ID}/settings`, scope: "org" },
    {
        name: "project",
        path: `/admin/organizations/${ORG_ID}/projects/${PROJECT_ID}`,
        scope: "project",
    },
    {
        name: "targets",
        path: `/admin/organizations/${ORG_ID}/projects/${PROJECT_ID}/targets`,
        scope: "project",
    },
    {
        name: "channels",
        path: `/admin/organizations/${ORG_ID}/projects/${PROJECT_ID}/channels`,
        scope: "project",
    },
    {
        name: "releases",
        path: `/admin/organizations/${ORG_ID}/projects/${PROJECT_ID}/releases`,
        scope: "project",
    },
    {
        name: "release-draft",
        path: `${PROJECT}/releases/new?draft=${DRAFT_ID}`,
        scope: "project",
    },
    {
        name: "channel-overview",
        path: `/admin/organizations/${ORG_ID}/projects/${PROJECT_ID}/channels/${CHANNEL_ID}`,
        scope: "project",
    },
    ...(
        [
            ["release-new", "releases/new"],
            ["project-locales", "settings/locales"],
            ["build-source", "settings/repository"],
            ["channel-settings", "channels/" + CHANNEL_ID + "?tab=settings"],
            ["channel-history", "channels/" + CHANNEL_ID + "?tab=history"],
            ["sparkle", "sparkle"],
            ["sparkle-publications", "sparkle?tab=publications"],
            ["sparkle-settings", "sparkle?tab=settings"],
            ["repositories", "repositories"],
            ...["apt", "rpm"].flatMap(format => [
                [format, `repositories/${format}`],
                [format + "-settings", `repositories/${format}/settings`],
                [format + "-packages", `repositories/${format}?tab=packages`],
                [format + "-snapshots", `repositories/${format}?tab=snapshots`],
            ] as const),
        ] as const
    ).map(([name, page]) => (
        {
            name,
            path: `${PROJECT}/${page}`,
            scope: "project",
        }
    )),
    {
        name: "signing-keys",
        path: `/admin/organizations/${ORG_ID}/projects/${PROJECT_ID}/settings/signing-keys`,
        scope: "project",
    },
    {
        name: "announcements",
        path: `/admin/organizations/${ORG_ID}/projects/${PROJECT_ID}/announcements`,
        scope: "project",
    },
    {
        name: "announcement-editor",
        path: `/admin/organizations/${ORG_ID}/projects/${PROJECT_ID}/announcements/${ANNOUNCEMENT_ID}`,
        scope: "project",
    },
    {
        name: "lobby",
        path: `/admin/organizations/${ORG_ID}/projects/${PROJECT_ID}/lobby`,
        scope: "project",
    },
    {
        name: "lobby-service",
        path: `/admin/organizations/${ORG_ID}/projects/${PROJECT_ID}/lobby/${SERVICE_ID}`,
        scope: "project",
    },
    {
        name: "mirrors",
        path: `/admin/organizations/${ORG_ID}/projects/${PROJECT_ID}/mirrors`,
        scope: "project",
    },
    {
        name: "project-settings",
        path: `/admin/organizations/${ORG_ID}/projects/${PROJECT_ID}/settings`,
        scope: "project",
    },
];

const listRoutes = new Set([
    "projects",
    "members",
    "access-rules",
    "channels",
    "announcements",
    "releases",
    "lobby",
    "mirrors",
]);

const shortRoutes = new Set([
    "organizations",
    "organization",
    "projects",
    "members",
    "access-rules",
    "org-settings",
    "targets",
    "channels",
    "announcements",
    "releases",
    "channel-overview",
    "signing-keys",
    "lobby",
    "mirrors",
    "lobby-service",
]);

const viewports = [
    { width: 1440, height: 900, label: "desktop" },
    { width: 1024, height: 768, label: "tablet" },
    { width: 390, height: 844, label: "mobile" },
];

test("audit all admin routes in light and dark", async ({ page }, testInfo) => {
    test.setTimeout(480_000);
    const errors: string[] = [];
    const warnings: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
        if (message.type() === "warning" && message.text().includes("disabled prop")) {
            warnings.push(message.text());
        }
    });

    for (const viewport of viewports) {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });

        for (const theme of ["light", "dark"] as const) {
            await page.emulateMedia({ colorScheme: theme });

            for (const route of routes) {
                const response = await page.goto(route.path);
                expect(response?.ok(), route.path).toBe(true);
                await expect(page.locator("main")).toBeVisible();

                const headings = page.locator("h1");
                await expect(headings).toHaveCount(1);
                await expect(headings.first()).toBeVisible();
                await expect(page.getByText("页面加载失败")).toHaveCount(0);

                await expect(headings.first()).toHaveCSS("font-size", "24px");

                const crumbs = page.locator("nav[aria-label=\"Breadcrumbs\"]").first();
                if ((
                        await crumbs.count()
                    ) > 0) {
                    const crumbBox = await crumbs.boundingBox();
                    const titleBox = await headings.first().boundingBox();
                    if (crumbBox && titleBox) {
                        expect(crumbBox.y).toBeLessThan(titleBox.y);
                    }
                }

                const overflow = await page.evaluate(() => {
                    return document.documentElement.scrollWidth - window.innerWidth;
                });
                if (overflow > 1) {
                    const offenders = await page.evaluate(() => {
                        return Array.from(document.querySelectorAll("*"))
                            .map((element) => (
                                {
                                    tag: element.tagName,
                                    className: typeof element.className === "string"
                                        ? element.className
                                        : "",
                                    right: element.getBoundingClientRect().right,
                                }
                            ))
                            .filter((item) => item.right > window.innerWidth + 1)
                            .slice(0, 8);
                    });
                    console.log("OVERFLOW", route.name, viewport.label, theme, overflow, offenders);
                }
                expect(overflow).toBeLessThanOrEqual(1);

                const baseBackground = await page
                    .locator("[data-component=\"BaseStyles\"]")
                    .evaluate((element) => getComputedStyle(element).backgroundColor);
                if (theme === "dark") {
                    expect(baseBackground).not.toBe("rgb(255, 255, 255)");
                }

                if (route.scope === "org") {
                    if (viewport.width > 768) {
                        await expect(page.locator("nav[aria-label=\"组织导航\"]").first())
                            .toBeVisible();
                    } else {
                        await expect(page.locator(".admin-mobile-menu")).toBeVisible();
                    }
                    await expect(page.locator(".project-sidebar")).toHaveCount(0);
                }

                if (route.scope === "project") {
                    if (viewport.width > 1024) {
                        await expect(page.locator(".project-sidebar")).toBeVisible();
                    } else {
                        await expect(page.locator(".project-mobile-nav")).toBeVisible();
                    }
                    await expect(page.locator("nav[aria-label=\"组织导航\"]")).toHaveCount(0);
                    const format = route.path.match(/\/repositories\/(apt|rpm)/)?.[1];
                    if (format) {
                        await expect(headings.first()).toContainText(format.toUpperCase());
                        if (!route.path.endsWith("/settings")) {
                            const tab = route.path.endsWith("=packages")
                                ? "安装包"
                                : route.path.endsWith("=snapshots")
                                    ? "快照"
                                    : "概览";
                            const tabs = page.getByRole("navigation", { name: "软件源视图" });
                            await expect(tabs.getByRole("link", { name: tab }))
                                .toHaveAttribute("aria-current", "page");
                        }
                    }
                }

                if (route.scope === "global") {
                    await expect(page.locator(".project-sidebar")).toHaveCount(0);
                    await expect(page.locator("nav[aria-label=\"组织导航\"]")).toHaveCount(0);
                }

                if (viewport.width === 1440) {
                    const documentSize = await page.evaluate(() => (
                        {
                            scrollHeight: document.documentElement.scrollHeight,
                            innerHeight: window.innerHeight,
                        }
                    ));
                    if (shortRoutes.has(route.name)) {
                        expect(documentSize.scrollHeight)
                            .toBeLessThanOrEqual(documentSize.innerHeight
                                                 + 1);
                    }

                    if (route.scope !== "global") {
                        const sidebar =
                            route.scope === "project"
                                ? page.locator(".project-sidebar")
                                : page.locator(".admin-sidebar");
                        const before = await sidebar.boundingBox();
                        expect(before).not.toBeNull();
                        if (before) {
                            expect(Math.round(before.y)).toBe(56);
                            expect(Math.round(before.height)).toBe(viewport.height - 56);
                        }
                        const borderWidth = await sidebar.evaluate(
                            (element) => getComputedStyle(element).borderRightWidth,
                        );
                        expect(borderWidth).toBe("1px");

                        await page.evaluate(() => window.scrollTo(0, 200));
                        const after = await sidebar.boundingBox();
                        expect(after).not.toBeNull();
                        if (after) {
                            expect(Math.round(after.y)).toBe(56);
                            expect(Math.round(after.height)).toBe(viewport.height - 56);
                        }
                        await page.evaluate(() => window.scrollTo(0, 0));
                    }

                    const titleBox = await headings.first().boundingBox();
                    if (route.name === "project" && titleBox) {
                        const firstCard = await page.locator(".stat-card").first().boundingBox();
                        const metaStrip = await page.locator(".gh-meta-strip")
                            .first()
                            .boundingBox();
                        const setup = await page.locator("section.gh-box.gh-list-row")
                            .first()
                            .boundingBox();
                        const contentTop = metaStrip
                            ? metaStrip.y + metaStrip.height
                            : titleBox.y + titleBox.height;
                        if (setup) {
                            expect(setup.y - contentTop).toBeLessThanOrEqual(40);
                        }
                        expect(firstCard).not.toBeNull();
                        if (firstCard) {
                            const previousBottom = setup
                                ? setup.y + setup.height
                                : contentTop;
                            expect(firstCard.y - previousBottom).toBeLessThanOrEqual(40);
                        }
                    }

                    if (listRoutes.has(route.name) && titleBox) {
                        const toolbar = await page.locator(".admin-list-toolbar")
                            .first()
                            .boundingBox();
                        expect(toolbar).not.toBeNull();
                        if (toolbar) {
                            expect(toolbar.y - (
                                titleBox.y + titleBox.height
                            )).toBeLessThanOrEqual(40);
                        }
                        if (route.name === "releases") {
                            const publish = page.getByRole("link", { name: "发布新版本" });
                            await expect(publish).toBeVisible();
                            await expect(publish)
                                .toHaveAttribute("href", PROJECT + "/releases/new");
                        } else {
                            const ctas = page.locator("button:visible")
                                .filter({ hasText: /新建|添加|创建/ });
                            await expect(ctas).toHaveCount(1);
                        }
                    }
                }

                if (viewport.width === 390) {
                    await expect(page.locator("table:visible")).toHaveCount(0);
                    const visibleGenericCards = page.locator(".admin-table-card:visible");
                    if ((
                            await visibleGenericCards.count()
                        ) > 0) {
                        const cardList = page.locator(".admin-table-cards:visible").first();
                        await expect(cardList).toBeVisible();
                        const cardBox = await visibleGenericCards.first().boundingBox();
                        if (cardBox) {
                            expect(cardBox.x + cardBox.width).toBeLessThanOrEqual(viewport.width
                                                                                  + 1);
                        }
                        const cardOverflow = await cardList.evaluate(
                            (element) => element.scrollWidth - element.clientWidth,
                        );
                        expect(cardOverflow).toBeLessThanOrEqual(1);
                    }
                    if (route.name === "members") {
                        await expect(page.locator(".mobile-card-list:visible")).toBeVisible();
                    }
                }

                await page.screenshot({
                    caret: "initial",
                    path: testInfo.outputPath(
                        "audit",
                        `${route.name}-${viewport.label}-${theme}.png`,
                    ),
                    fullPage: true,
                });
            }
        }
    }

    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
});

test("keeps the release list filters when returning from a draft", async ({ page }) => {
    await page.goto(PROJECT + "/releases?state=draft&q=1.0");
    const channel = page.getByRole("combobox", { name: "发布频道" });
    await channel.selectOption(CHANNEL_ID);
    const draft = page.getByRole("link", { name: "1.0.0", exact: true });
    await expect(page.getByRole("row").filter({ has: draft })).toContainText("稳定版");
    await draft.click();
    await expect(page.getByLabel("版本号")).toHaveValue("1.0.0");
    await page.getByText("取消", { exact: true }).click();
    await expect(channel).toHaveValue(CHANNEL_ID);
    await expect(page.getByRole("combobox", { name: "状态" })).toHaveValue("draft");
    await expect(page.getByPlaceholder("搜索版本号或提交")).toHaveValue("1.0");
});

test(
    "preserves unsaved translations when the publisher chooses to keep editing",
    async ({ page }) => {
        await page.goto(`${PROJECT}/releases/new?draft=${DRAFT_ID}`);
        const version = page.getByLabel("版本号");
        const notes = page.getByRole("textbox", { name: "更新日志", exact: true });
        const language = page.getByLabel("更新日志语言");
        await version.fill("1.2.3");
        await notes.fill("本次更新");
        await language.selectOption("en-US");
        await notes.fill("What's new");
        await expect(page.getByRole("link", { name: "配置发布频道" }))
            .toHaveAttribute("target", "_blank");
        await page.getByRole("link", { name: "取消", exact: true }).click();
        await page.getByRole("alertdialog").getByRole("button", { name: "继续编辑" }).click();
        await expect(version).toHaveValue("1.2.3");
        await expect(notes).toHaveValue("What's new");
        await language.selectOption("zh-CN");
        await expect(notes).toHaveValue("本次更新");
    },
);

test("long version names fit on a mobile release card", async ({ page, baseURL }) => {
    const api = `/api/v3/organizations/${ORG_ID}/projects/${PROJECT_ID}/automation/drafts`;
    const headers = { origin: new URL(baseURL!).origin, "sec-fetch-site": "same-origin" };
    const version = "2.1.0-" + "a".repeat(58);
    const created = await page.request.post(api, {
        headers,
        data: { version, channelId: CHANNEL_ID, translations: {} },
    });
    expect(created.ok()).toBe(true);
    const { id, revision } = await created.json();
    try {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto(PROJECT + "/releases");
        const card = page.locator(".admin-table-card").filter({ hasText: version });
        await expect(card).toBeVisible();
        expect(await card.evaluate(element => element.scrollWidth - element.clientWidth))
            .toBeLessThanOrEqual(1);
        expect(await page.evaluate(() => document.documentElement.scrollWidth))
            .toBeLessThanOrEqual(390);
    } finally {
        const removed = await page.request.delete(`${api}/${id}?revision=${revision}`, { headers });
        expect(removed.ok()).toBe(true);
    }
});

test("topbar fits narrow viewports", async ({ page }) => {
    for (const width of [320, 360, 375, 390]) {
        await page.setViewportSize({ width, height: 844 });
        for (const path of [
            `/admin/organizations/${ORG_ID}`,
            `/admin/organizations/${ORG_ID}/projects/${PROJECT_ID}`,
        ]) {
            await page.goto(path);
            const dimensions = await page.evaluate(() => (
                {
                    scrollWidth: document.documentElement.scrollWidth,
                    innerWidth: window.innerWidth,
                }
            ));
            expect(dimensions.scrollWidth).toBeLessThanOrEqual(dimensions.innerWidth);
            const brand = page.getByRole("link", { name: "apiv3", exact: true });
            await expect(brand).toBeVisible();
            expect(await brand.evaluate((link) => link.scrollWidth <= link.clientWidth)).toBe(true);
            const switcher = page.getByRole("button", { name: "切换组织" });
            expect(
                await switcher.evaluate((button) => button.scrollWidth <= button.clientWidth),
            ).toBe(true);
            const language = page.getByRole("button", { name: "切换界面语言" });
            const orgRight = await switcher.evaluate((button) => button.getBoundingClientRect().right);
            const langLeft = await language.evaluate((button) => button.getBoundingClientRect().left);
            expect(orgRight).toBeLessThanOrEqual(langLeft);
            const topbar = await page.locator(".admin-topbar").boundingBox();
            expect(topbar).not.toBeNull();
            if (topbar) {
                expect(topbar.width).toBeLessThanOrEqual(width);
            }
        }
    }
});

test("theme persists after reload", async ({ page }) => {
    await page.goto("/admin");
    const toggle = page.getByRole("button", { name: /切换主题/ });
    await toggle.click();
    await toggle.click();
    await expect(toggle).toHaveAttribute("title", "主题：深色");
    await page.reload();
    const reloadedToggle = page.getByRole("button", { name: /切换主题/ });
    await expect(reloadedToggle).toHaveAttribute("title", "主题：深色");
    const background = await page
        .locator("[data-component=\"BaseStyles\"]")
        .evaluate((element) => getComputedStyle(element).backgroundColor);
    expect(background).not.toBe("rgb(255, 255, 255)");
});

test("favicon does not 404", async ({ page }) => {
    const missing: string[] = [];
    page.on("response", (response) => {
        if (response.status() === 404) {
            missing.push(response.url());
        }
    });
    await page.goto("/admin");
    await page.waitForTimeout(500);
    expect(missing.filter((url) => url.includes("favicon"))).toEqual([]);
});
