#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { validateDevice } from "./device.mjs";
import { requireThat, SHA, UUID } from "./protocol.mjs";
import { xpath } from "./verify-sparkle.mjs";

const PKCS11_BIN = fileURLToPath(new URL("./bin/pkcs11", import.meta.url));

export function validateFeed(request, policy) {
    const { planId, projectId, destination, required, sha256 } = request;
    const bytes = Buffer.from(request.bytes, "base64");
    requireThat(
        policy
            && destination === "sparkle"
            && UUID.test(planId)
            && UUID.test(projectId)
            && bytes.length <= 2097152
            && bytes.toString("utf8", 0, 6) === "<?xml "
            && !bytes.includes("<!DOCTYPE")
            && createHash("sha256").update(bytes).digest("hex") === sha256,
        "unapproved Sparkle feed",
    );
    const value = (expr) => xpath(bytes, expr);
    const publication =
        "/rss/channel/*[local-name()='publication' and namespace-uri()='https://better-apiv3.invalid/ns/sparkle']";
    const field = (name) => value(`string(${publication}/@${name})`);
    requireThat(
        value("count(/rss/channel)") === "1"
            && value(`count(${publication})`) === "1"
            && field("bundleIdentifier") === policy.bundleId
            && field("deploymentId") === planId
            && Date.parse(field("expiresAt")) > Date.now(),
        "wrong scope or expired feed",
    );
    const kind = field("kind");
    const link = new URL(value("string(/rss/channel/link)"));
    const page = new URL(policy.feedUrl);
    requireThat(
        link.protocol === "https:"
            && !link.username
            && !link.password
            && link.origin === page.origin
            && link.pathname === page.pathname,
        "wrong feed URL",
    );
    const items = value("count(/rss/channel/item)");
    if (kind === "pause") {
        requireThat(items === "0", "pause contains update");
    } else {
        const item = "/rss/channel/item/enclosure";
        const url = new URL(value(`string(${item}/@url)`));
        const digest = value(`string(${item}/@*[local-name()='sha256'])`);
        const signature = value(`string(${item}/@*[local-name()='edSignature'])`);
        requireThat(
            kind === "release"
                && items === "1"
                && value(`count(${item})`) === "1"
                && SHA.test(digest)
                && url.protocol === "https:"
                && !url.username
                && !url.password
                && url.href.startsWith(
                    `${policy.archiveBase.replace(/\/+$/, "")}/automation/${projectId}/${digest}/`,
                )
                && !url.search
                && !url.hash
                && url.pathname.endsWith(".zip")
                && Buffer.from(signature, "base64").length === 64
                && /^[1-9][0-9]*$/.test(
                    value("string(/rss/channel/item/*[local-name()='version'])"),
                ),
            "unexpected Sparkle archive",
        );
    }
    requireThat(
        required.length === 2
            && ["ml-dsa-87", "rsa-4096"].every((scheme) =>
                required.some(
                    (k) =>
                        k.scheme === scheme
                        && SHA.test(k.keyId)
                        && policy.keyIds.includes(k.keyId)
                        && value(
                            `count(/rss/channel/*[local-name()='signaturePolicy' and @scope='sparkle_feed' and @domain='apiv3-sparkle-v1']/*[local-name()='requiredKey' and @scheme='${scheme}' and @keyId='${k.keyId}'])`,
                        ) === "1",
                ),
            ),
        "wrong feed signing keys",
    );
    return bytes;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const request = JSON.parse(readFileSync(0, "utf8"));
    const config = JSON.parse(readFileSync("/etc/apiv3/distribution.json", "utf8"));
    const policy = config[request.projectId]?.[request.channelId]?.sparkle;
    const input = validateFeed(request, policy);
    const signatures = request.required.map(({ scheme, keyId }) => {
        const device = policy.devices[keyId];
        validateDevice(device);
        const signature = execFileSync(
            PKCS11_BIN,
            [
                `sparkle-${scheme}`,
                device.module,
                device.tokenSerial,
                device.ckaIdHex,
                device.pinFile,
            ],
            { input, timeout: 10000, maxBuffer: 16384, env: { PATH: "/usr/bin:/bin" } },
        );
        return { scheme, keyId, signature: signature.toString("base64") };
    });
    process.stdout.write(JSON.stringify({ signatures }));
}
