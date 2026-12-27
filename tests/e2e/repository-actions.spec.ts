import { expect, test } from "@playwright/test";

const org = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const project = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const channel = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const path = `/admin/organizations/${org}/projects/${project}/repositories`;

test(
    "keeps the selected repository format when opening settings and inspecting snapshots",
    async ({ page }) => {
        const items = ["apt", "rpm"].map((format, index) => (
            {
                id: `snapshot-${format}`,
                format,
                channelId: channel,
                publicationSequence: index + 1,
                repoArch: index
                    ? "aarch64"
                    : null,
                source: "release",
                state: "verified",
                createdAt: new Date().toISOString(),
                unsignedEntrySha256: "a".repeat(64),
            }
        ));
        await page.route(
            "**/repositories/publications",
            route => route.fulfill({ json: { items } }),
        );
        await page.goto(path + "/apt?tab=snapshots");
        await page.getByRole("button", { name: "APT #1" }).click();
        await expect(page.getByRole("dialog")).toContainText("snapshot-apt");
        await page.keyboard.press("Escape");
        const sidebar = page.getByRole("navigation", { name: "项目导航" });
        await sidebar.getByRole("link", { name: "RPM" }).click();
        await expect(page).toHaveURL(path + "/rpm");
        await page.getByRole("link", { name: "快照", exact: true }).click();
        await page.getByRole("button", { name: "RPM #2" }).click();
        await expect(page.getByRole("dialog")).toContainText("snapshot-rpm");
        await page.keyboard.press("Escape");
        await page.getByRole("link", { name: "RPM 设置" }).click();
        await expect(page).toHaveURL(path + "/rpm/settings?tab=snapshots");
        await page.getByRole("button", { name: "取消" }).click();
        await expect(page).toHaveURL(path + "/rpm?tab=snapshots");
    },
);
