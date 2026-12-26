import { expect, test } from "@playwright/test";

const ORG_ID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const PROJECT_ID = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const SERVICE_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CHANNEL_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const ANNOUNCEMENT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const RELEASE_ID = "99999999-9999-4999-8999-999999999999";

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
        name: "release-detail",
        path: `/admin/organizations/${ORG_ID}/projects/${PROJECT_ID}/releases/${RELEASE_ID}`,
        scope: "project",
    },
    {
        name: "channel-deployments",
        path: `/admin/organizations/${ORG_ID}/projects/${PROJECT_ID}/channels/${CHANNEL_ID}`,
        scope: "project",
    },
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
    "targets",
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
    "project",
    "targets",
    "channels",
    "announcements",
    "releases",
    "channel-deployments",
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
    test.setTimeout(300_000);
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
                await page.goto(route.path);
                await expect(page.getByText("页面加载失败")).toHaveCount(0);
                await expect(page.locator("main")).toBeVisible();

                const headings = page.locator("h1");
                await expect(headings).toHaveCount(1);
                await expect(headings.first()).toBeVisible();

                const titleSize = await headings.first().evaluate((element) => {
                    return getComputedStyle(element).fontSize;
                });
                expect(titleSize).toBe("20px");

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
                        await expect(page.locator("nav[aria-label=\"组织导航\"]").first()).toBeVisible();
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
                }

                if (route.scope === "global") {
                    await expect(page.locator(".project-sidebar")).toHaveCount(0);
                    await expect(page.locator("nav[aria-label=\"组织导航\"]")).toHaveCount(0);
                }

                if (viewport.width <= 768 && route.scope === "org") {
                    await expect(page.locator(".admin-mobile-menu")).toBeVisible();
                }

                if (viewport.width <= 1024 && route.scope === "project") {
                    await expect(page.locator(".project-mobile-nav")).toBeVisible();
                }

                if (viewport.width === 1440) {
                    const documentSize = await page.evaluate(() => (
                        {
                            scrollHeight: document.documentElement.scrollHeight,
                            innerHeight: window.innerHeight,
                        }
                    ));
                    if (shortRoutes.has(route.name)) {
                        expect(documentSize.scrollHeight).toBeLessThanOrEqual(documentSize.innerHeight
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
                        const metaStrip = await page.locator(".gh-meta-strip").first().boundingBox();
                        const contentTop = metaStrip
                            ? metaStrip.y + metaStrip.height
                            : titleBox.y + titleBox.height;
                        expect(firstCard).not.toBeNull();
                        if (firstCard) {
                            expect(firstCard.y - contentTop).toBeLessThanOrEqual(40);
                        }
                    }

                    if (listRoutes.has(route.name) && titleBox) {
                        const toolbar = await page.locator(".admin-list-toolbar").first().boundingBox();
                        expect(toolbar).not.toBeNull();
                        if (toolbar) {
                            expect(toolbar.y - (
                                titleBox.y + titleBox.height
                            )).toBeLessThanOrEqual(40);
                        }
                        const ctas = page
                            .locator("button:visible")
                            .filter({ hasText: /新建|添加|创建/ });
                        await expect(ctas).toHaveCount(1);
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
