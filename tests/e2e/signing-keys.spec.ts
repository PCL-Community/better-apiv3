import { expect, test } from "@playwright/test";
import { generateKeyPairSync } from "node:crypto";

const org = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const project = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const path = `/admin/organizations/${org}/projects/${project}/settings/signing-keys`;

test(
    "requires explicit usage before accepting a public key in the unfiltered list",
    async ({ page }) => {
        await page.goto(path);
        await page.getByRole("button", { name: "登记公钥" }).click();
        const dialog = page.getByRole("dialog", { name: "登记签名公钥" });
        const usage = dialog.getByRole("combobox", { name: /用途/ });
        const submit = dialog.getByRole("button", { name: "登记", exact: true });
        await expect(usage).toHaveValue("");
        await expect(submit).toBeDisabled();
        await expect(dialog.getByRole("textbox")).toHaveCount(0);
        await usage.selectOption("apt_repo");
        const key = dialog.getByRole("textbox", { name: /OpenPGP 公钥/ });
        await key.fill("-----BEGIN PUBLIC KEY-----");
        await expect(submit).toBeDisabled();
        await key.fill("-----BEGIN PGP PRIVATE KEY BLOCK-----");
        await expect(dialog.getByText("检测到私钥，请改用公钥。")).toBeVisible();
        await expect(submit).toBeDisabled();
    },
);

test(
    "prefills the filtered usage and keeps a newly registered key visible after changing it",
    async ({ page }) => {
        await page.goto(path);
        const filter = page.getByRole("combobox", { name: "按用途筛选" });
        await filter.selectOption("rpm_repo");
        await expect(page).toHaveURL(path + "?usage=rpm_repo");
        await page.getByRole("button", { name: "登记公钥" }).click();
        const dialog = page.getByRole("dialog", { name: "登记签名公钥" });
        const usage = dialog.getByRole("combobox", { name: /用途/ });
        await expect(usage).toHaveValue("rpm_repo");
        await expect(dialog.getByRole("textbox", { name: /OpenPGP 公钥/ })).toBeVisible();
        await usage.selectOption("sparkle_feed");
        const { publicKey } = generateKeyPairSync("ml-dsa-87");
        await dialog.getByRole("textbox", { name: /PEM/ }).fill(
            publicKey.export({ type: "spki", format: "pem" }).toString(),
        );
        const response = page.waitForResponse((res) => res.url().endsWith("/signing-keys")
                                                       && res.request().method() === "POST");
        await dialog.getByRole("button", { name: "登记", exact: true }).click();
        const created = await response;
        expect(created.status()).toBe(201);
        const key = await created.json();
        expect(key).toMatchObject({ usage: "sparkle_feed", scheme: "ml-dsa-87" });
        await expect(filter).toHaveValue("sparkle_feed");
        await page.reload();
        await expect(filter).toHaveValue("sparkle_feed");
        await expect(page.getByRole("button", { name: "复制 Key ID " + key.keyId })).toBeVisible();
        await filter.selectOption("all");
        await expect(page).toHaveURL(path);
    },
);
