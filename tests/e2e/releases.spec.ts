import { expect, test } from "@playwright/test";

const ORG_ID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const PROJECT_ID = "ffffffff-ffff-4fff-8fff-ffffffffffff";

test("creates a release and uploads an artifact", async ({ page }) => {
    test.setTimeout(120_000);
    const suffix = Date.now().toString().slice(-6);
    const version = `1.0.${suffix}`;
    const versionCode = 100_000 + Number(suffix);

    await page.goto(
        `/admin/organizations/${ORG_ID}/projects/${PROJECT_ID}/releases`,
    );
    await page.getByRole("button", { name: "新建版本" }).click();
    await page.getByLabel("版本号").fill(version);
    await page.getByLabel("版本代码").fill(String(versionCode));
    await page.getByRole("dialog").getByRole("button", { name: "创建版本" }).click();
    await expect(page.getByRole("heading", { name: `版本 ${version}` })).toBeVisible();

    await page.getByRole("button", { name: "上传产物" }).click();
    const dialog = page.getByRole("dialog", { name: "上传产物" });
    await dialog.locator("input[type=\"file\"]").setInputFiles({
        name: "release-test.exe",
        mimeType: "application/octet-stream",
        buffer: Buffer.from(`apiv3 release ${suffix}`),
    });
    await dialog.getByRole("button", { name: "开始上传" }).click();
    await expect(dialog.getByText("已完成", { exact: true })).toBeVisible({
        timeout: 60_000,
    });
    await dialog.getByRole("button", { name: "关闭", exact: true }).last().click();
    await expect(page.getByRole("table").getByText("已验证")).toBeVisible();
});

test("verifies an external bsdiff patch", async ({ page }) => {
    test.setTimeout(180_000);
    const { execFile } = await import("node:child_process");
    const { promisify } = await import("node:util");
    const { createHash } = await import("node:crypto");
    const { mkdtemp, readFile, rm, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const exec = promisify(execFile);
    const suffix = Date.now().toString().slice(-6);
    const baseVersion = `2.0.${suffix}`;
    const targetVersion = `2.1.${suffix}`;
    const baseCode = 200_000 + Number(suffix);
    const targetCode = 201_000 + Number(suffix);
    const baseContent = Buffer.from(`patch base ${suffix}\n`);
    const targetContent = Buffer.from(`patch target ${suffix}, a slightly longer body\n`);
    const sha256 = (value: Buffer) => createHash("sha256").update(value).digest("hex");
    const baseSha = sha256(baseContent);
    const targetSha = sha256(targetContent);

    async function createRelease(version: string, versionCode: number) {
        await page.goto(
            `/admin/organizations/${ORG_ID}/projects/${PROJECT_ID}/releases`,
        );
        await page.getByRole("button", { name: "新建版本" }).click();
        await page.getByLabel("版本号").fill(version);
        await page.getByLabel("版本代码").fill(String(versionCode));
        await page.getByRole("dialog").getByRole("button", { name: "创建版本" }).click();
        await expect(page.getByRole("heading", { name: `版本 ${version}` })).toBeVisible();
    }

    async function uploadArtifact(fileName: string, content: Buffer) {
        await page.getByRole("button", { name: "上传产物" }).click();
        const dialog = page.getByRole("dialog", { name: "上传产物" });
        await dialog.locator("input[type=\"file\"]").setInputFiles({
            name: fileName,
            mimeType: "application/octet-stream",
            buffer: content,
        });
        await dialog.getByRole("button", { name: "开始上传" }).click();
        await expect(dialog.getByText("已完成", { exact: true })).toBeVisible({
            timeout: 60_000,
        });
        await dialog.getByRole("button", { name: "关闭", exact: true }).last().click();
        await expect(page.getByRole("table").getByText("已验证")).toBeVisible();
    }

    await createRelease(baseVersion, baseCode);
    await uploadArtifact("patch-base.exe", baseContent);
    await createRelease(targetVersion, targetCode);
    await uploadArtifact("patch-target.exe", targetContent);

    const dir = await mkdtemp(join(tmpdir(), "apiv3-patch-e2e-"));
    try {
        const basePath = join(dir, "base");
        const targetPath = join(dir, "target");
        const patchPath = join(dir, "patch");
        await writeFile(basePath, baseContent);
        await writeFile(targetPath, targetContent);
        await exec(process.env.BSDIFF_PATH || "bsdiff", [basePath, targetPath, patchPath]);
        const patch = await readFile(patchPath);
        const expectedName = `${baseSha}_${targetSha}.patch`;

        await page.getByRole("button", { name: "上传补丁" }).click();
        const dialog = page.getByRole("dialog", { name: "上传补丁" });
        await dialog.locator("input[type=\"file\"]").setInputFiles({
            name: expectedName,
            mimeType: "application/octet-stream",
            buffer: patch,
        });
        await dialog.getByRole("button", { name: "开始上传" }).click();
        await expect(dialog.getByText("已完成", { exact: true })).toBeVisible({
            timeout: 60_000,
        });
        await dialog.getByRole("button", { name: "关闭", exact: true }).last().click();
        await expect(page.getByText(expectedName)).toBeVisible();
        await expect(
            page.getByText(expectedName).locator("..").getByText("已验证"),
        ).toBeVisible({ timeout: 60_000 });
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});
