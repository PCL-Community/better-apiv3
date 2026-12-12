import { expect, test } from "@playwright/test";
import { constants, createHash, generateKeyPairSync, sign, verify } from "node:crypto";

const ORG_ID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const PROJECT_ID = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const ORIGIN = "http://localhost:3100";

test("prepares, signs, and deploys a channel manifest", async ({ page }) => {
    test.setTimeout(180_000);
    const suffix = Date.now().toString().slice(-6);
    const version = `4.0.${suffix}`;
    const versionCode = 400_000 + Number(suffix);
    const content = Buffer.from(`publishing e2e ${suffix}\n`);
    const contentSha = createHash("sha256").update(content).digest("hex");
    const ml = generateKeyPairSync("ml-dsa-87");
    const rsa = generateKeyPairSync("rsa", { modulusLength: 4096 });
    const base = `/api/v3/organizations/${ORG_ID}/projects/${PROJECT_ID}`;
    const api = (
        path: string,
        options: { method?: string; data?: unknown; headers?: Record<string, string> } = {},
    ) =>
        page.request.fetch(`${base}${path}`, {
            ...options,
            headers: {
                origin: ORIGIN,
                "sec-fetch-site": "same-origin",
                ...(
                    options.headers ?? {}
                ),
            },
        } as never);

    await page.goto(`/admin/organizations/${ORG_ID}/projects/${PROJECT_ID}/releases`);
    await page.getByRole("button", { name: "新建版本" }).click();
    await page.getByLabel("版本号").fill(version);
    await page.getByLabel("版本代码").fill(String(versionCode));
    await page.getByRole("dialog").getByRole("button", { name: "创建版本" }).click();
    await expect(page.getByRole("heading", { name: `版本 ${version}` })).toBeVisible();
    const releaseId = page.url().split("/").pop()!;

    const targetsResponse = await api("/targets");
    const targets = (
        (
            await targetsResponse.json()
        ) as {
            items: Array<{ id: string; delivery: string; packageFormat: string }>;
        }
    ).items.filter((target) => target.delivery === "direct");
    expect(targets.length).toBeGreaterThan(0);
    for (const target of targets) {
        await page.getByRole("button", { name: "上传产物" }).click();
        const upload = page.getByRole("dialog", { name: "上传产物" });
        await upload.getByLabel("目标").selectOption(target.id);
        await upload.locator("input[type=\"file\"]").setInputFiles({
            name: `publishing-${target.packageFormat}.exe`,
            mimeType: "application/octet-stream",
            buffer: content,
        });
        await upload.getByRole("button", { name: "开始上传" }).click();
        await expect(upload.getByText("已完成", { exact: true })).toBeVisible({ timeout: 60_000 });
        await upload.getByRole("button", { name: "关闭", exact: true }).last().click();
        await expect(page.getByRole("table").getByText("已验证").first()).toBeVisible();
    }

    const mlKeyResponse = await api("/signing-keys", {
        method: "POST",
        data: {
            scheme: "ml-dsa-87",
            publicKey: ml.publicKey.export({ type: "spki", format: "pem" }).toString(),
        },
    });
    expect(mlKeyResponse.status()).toBe(201);
    const mlKey = (
        await mlKeyResponse.json()
    ) as { keyId: string };
    const rsaKeyResponse = await api("/signing-keys", {
        method: "POST",
        data: {
            scheme: "rsa-4096",
            publicKey: rsa.publicKey.export({ type: "spki", format: "pem" }).toString(),
        },
    });
    expect(rsaKeyResponse.status()).toBe(201);
    const rsaKey = (
        await rsaKeyResponse.json()
    ) as { keyId: string };

    await page.getByRole("button", { name: "准备发布" }).click();
    await expect
        .poll(async () => {
            const response = await api(`/releases/${releaseId}/preparations`);
            const body = (
                await response.json()
            ) as { items: Array<{ id: string; state: string }> };
            return body.items[0]?.state;
        }, { timeout: 60_000 })
        .toBe("awaiting_signature");
    const prepsResponse = await api(`/releases/${releaseId}/preparations`);
    const preparation = (
        (
            await prepsResponse.json()
        ) as { items: Array<{ id: string }> }
    ).items[0]!;
    const publicationsResponse = await api(`/preparations/${preparation.id}/publications`);
    const publications = (
        (
            await publicationsResponse.json()
        ) as {
            items: Array<{ id: string; targetId: string; sha256: string }>;
        }
    ).items;
    expect(publications.length).toBeGreaterThan(0);
    const portableTarget = targets.find((target) => target.packageFormat === "portable");
    expect(portableTarget).toBeTruthy();
    let portablePublication: { id: string; targetId: string; sha256: string } | null = null;
    let portableBytes: Buffer | null = null;
    for (const publicationItem of publications) {
        const contentResponse = await api(`/publications/${publicationItem.id}/content`);
        expect(contentResponse.status()).toBe(200);
        const manifestBytes = Buffer.from(await contentResponse.body());
        expect(createHash("sha256").update(manifestBytes).digest("hex")).toBe(
            publicationItem.sha256,
        );
        if (publicationItem.targetId === portableTarget!.id) {
            portablePublication = publicationItem;
            portableBytes = manifestBytes;
        }
        const mlSignature = sign(null, manifestBytes, {
            key: ml.privateKey,
            context: Buffer.from("apiv3-manifest-v1"),
        });
        const rsaSignature = sign("sha512", manifestBytes, {
            key: rsa.privateKey,
            padding: constants.RSA_PKCS1_PSS_PADDING,
            saltLength: 64,
        });
        const submit = await api(`/publications/${publicationItem.id}/signatures`, {
            method: "POST",
            data: {
                signatures: [
                    {
                        scheme: "ml-dsa-87",
                        keyId: mlKey.keyId,
                        signature: mlSignature.toString("base64"),
                    },
                    {
                        scheme: "rsa-4096",
                        keyId: rsaKey.keyId,
                        signature: rsaSignature.toString("base64"),
                    },
                ],
            },
        });
        expect(submit.status()).toBe(200);
    }
    expect(portablePublication).not.toBeNull();
    expect(portableBytes).not.toBeNull();
    const publication = portablePublication!;
    const manifestBytes = portableBytes!;

    await page.reload();
    await expect(page.getByRole("button", { name: "部署" })).toBeVisible();
    await page.getByRole("button", { name: "部署" }).click();
    await expect(page.getByText("部署已创建")).toBeVisible();

    const publicManifest = await page.request.get(
        `/v3/e2e/pcl-ce/updates/stable?platform=windows&arch=x64&package_format=portable`,
    );
    expect(publicManifest.status()).toBe(200);
    const publicBytes = Buffer.from(await publicManifest.body());
    const parsed = JSON.parse(publicBytes.toString()) as {
        schemaVersion: number;
        asset: { sha256: string; downloads: string[] } | null;
    };
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.asset?.sha256).toBe(contentSha);
    expect(publicBytes.equals(manifestBytes)).toBe(true);
    const mlPublicResponse = await page.request.get(
        `/v3/e2e/pcl-ce/manifests/${publication.sha256}.json.mldsa`,
    );
    const rsaPublicResponse = await page.request.get(
        `/v3/e2e/pcl-ce/manifests/${publication.sha256}.json.rsa`,
    );
    expect(mlPublicResponse.status()).toBe(200);
    expect(rsaPublicResponse.status()).toBe(200);
    expect(
        verify(
            null,
            publicBytes,
            { key: ml.publicKey, context: Buffer.from("apiv3-manifest-v1") },
            Buffer.from(await mlPublicResponse.body()),
        ),
    ).toBe(true);
    expect(
        verify(
            "sha512",
            publicBytes,
            {
                key: rsa.publicKey,
                padding: constants.RSA_PKCS1_PSS_PADDING,
                saltLength: 64,
            },
            Buffer.from(await rsaPublicResponse.body()),
        ),
    ).toBe(true);
});
