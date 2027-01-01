import assert from "node:assert/strict";
import { constants, createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const [dir, origin, kind] = process.argv.slice(2);
assert(dir && /^http:\/\/127\.0\.0\.1:\d+$/.test(origin));
assert(["content", "updates"].includes(kind));

const content = kind === "content";
const org = content ? "sample-content" : "sample";

await mkdir(dir, { mode: 0o700 });

const sha = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");

const now = Date.now();

const stamp = (hours = 0) => new Date(now + hours * 3600000).toISOString();

const save = async (name: string, data: object) => {
    const bytes = Buffer.from(JSON.stringify(data));
    await writeFile(join(dir, `${name}.json`), bytes);

    return { sha256: sha(bytes), bytes: bytes.length };
};

function authority() {
    const pairs = [
        generateKeyPairSync("ml-dsa-87"),
        generateKeyPairSync("rsa", { modulusLength: 4096 }),
    ];

    const keys = pairs.map(({ publicKey }, i) => {
        const der = publicKey.export({ type: "spki", format: "der" });

        return {
            algorithm: i ? "rsa-4096-pss-sha512" : "ml-dsa-87",
            keyid: sha(der),
            spkiBase64: der.toString("base64"),
        };
    });

    const signatures = (input: Buffer, domain?: string) =>
        [
            sign(null, input, {
                key: pairs[0].privateKey,
                ...(domain ? { context: Buffer.from(domain) } : {}),
            }),
            sign(
                "sha512",
                domain ? Buffer.concat([Buffer.from(domain), Buffer.of(0), input]) : input,
                {
                    key: pairs[1].privateKey,
                    padding: constants.RSA_PKCS1_PSS_PADDING,
                    saltLength: 64,
                },
            ),
        ].map((s) => s.toString("base64"));

    return {
        keys,
        signatures,
        seal(payloadType: string, data: object) {
            const raw = Buffer.from(JSON.stringify(data));
            const input = Buffer.concat([
                Buffer.from(["DSSEv1", payloadType.length, payloadType, raw.length, ""].join(" ")),
                raw,
            ]);

            return {
                payloadType,
                payload: raw.toString("base64"),
                signatures: signatures(input).map((sig, i) => ({ keyid: keys[i].keyid, sig })),
            };
        },
    };
}

const roots = authority(),
    channel = authority();

const identity = {
    orgId: randomUUID(),
    projectId: randomUUID(),
    project: "app",
    channelId: randomUUID(),
    channel: "stable",
};

const scope = { ...identity, epoch: 1, policyVersion: 1 };
const type = "application/vnd.apiv3.channel-head.v1+json";
type SparkleKey = { keyId: string; scheme: "rsa-4096" | "ml-dsa-87"; spkiBase64: string };
const sparkleKeys: SparkleKey[] = [];
const policy = {
    ...scope,
    payloadType: type,
    keys: channel.keys,
    ...(content ? { sparkleKeys } : {}),
};
const releaseId = randomUUID();
type Artifact = { name: string; sha256: string; bytes: number; publish: boolean };
type Archive = Artifact & {
    sparkle: true;
    arch: string;
    sparkleSignature: string;
    sparkleVersion: string;
};
const targets = [];
const files: (Archive | (Artifact & { sparkle: false }))[] = [];
const archive = generateKeyPairSync("ed25519");

for (const [platform, packageFormat, format, ext] of [
    ["linux", "tar-gz", "tar_gz", "tar.gz"],
    ["macos", "macos-app", "zip", "zip"],
    ["windows", "portable", "single_file", "exe"],
]) {
    for (const arch of ["arm64", "x64"]) {
        const name = `${["app", platform, arch].join("-")}.${ext}`;
        const body = Buffer.from(`test-file-${name}`);
        const metadata = { name, sha256: sha(body), bytes: body.length };

        targets.push({
            platform,
            arch,
            packageFormat,
            format,
            ...metadata,
            url: `https://cdn.example.test/${name}`,
            mirrors: [],
            patches: [],
            repositories: [],
            repositoryPackages: [],
        });

        const file = { ...metadata, publish: false };

        if (content && platform === "macos") {
            files.push({
                ...file,
                sparkle: true,
                arch,
                sparkleSignature: sign(null, body, archive.privateKey).toString("base64"),
                sparkleVersion: "1203",
            });
        } else {
            files.push({ ...file, sparkle: false });
        }
    }
}

const release = {
    ...identity,
    releaseId,
    repositoryId: 77,
    commit: "d".repeat(40),
    version: "1.2.3",
    versionCode: 123,
    changes: "版本说明\n\nRelease notes.",
    targets,
    files,
};
export type Release = typeof release;

const index = await save("index", release);

async function contentFixture() {
    const feed = authority();

    sparkleKeys.push(
        ...feed.keys.map(({ keyid, spkiBase64 }, i): SparkleKey => ({
            keyId: keyid,
            scheme: i ? "rsa-4096" : "ml-dsa-87",
            spkiBase64,
        })),
    );

    const feeds = [];

    for (const file of files.filter((f) => f.sparkle)) {
        const xml = appcast(file);
        const signatures = feed.signatures(xml, "apiv3-sparkle-v1").map((signatureBase64, i) => ({
            scheme: sparkleKeys[i].scheme,
            signatureBase64,
        }));
        await writeFile(join(dir, `${file.arch}.xml`), xml);
        feeds.push({ arch: file.arch, digest: sha(xml), expiresAt: stamp(24), signatures });
    }

    const announcements = ["pinned", "normal", "private", "other-channel"].map((name, i) => ({
        id: randomUUID(),
        state: i === 2 ? "draft" : "published",
        pinned: i === 0,
        publishedAt: i === 2 ? null : stamp((i - 4) / 60),
        scopeChannels: [i === 3 ? "beta" : "stable"],
        scopePlatforms: ["windows"],
        scopePackages: ["portable"],
        translations: ["zh-CN", "en-US"].map((locale) => ({
            locale,
            title: `${name} ${locale}`,
            bodyMarkdown: `**${name}**`,
            actions: [{ label: "Open", url: "https://example.test/guide" }],
            reviewedAt: i && locale === "en-US" ? null : stamp(),
        })),
    }));

    return {
        announcements,
        feedTitle: "Desktop Test",
        feeds,
        notes: [
            { locale: "zh-CN", notesMarkdown: "<summary>更新说明</summary>\n\n详细日志" },
            { locale: "en-US", notesMarkdown: "<summary>New features</summary>\n\nChanges" },
        ],
        service: {
            id: randomUUID(),
            slug: "relay",
            name: "Relay",
            critical: true,
            staleAfterSeconds: 3600,
        },
        observation: { observedAt: stamp(), status: "degraded", reason: "Maintenance pending" },
    };
}

export type Content = Awaited<ReturnType<typeof contentFixture>>;

if (content) {
    await save("content", await contentFixture());
}

const delegate = (revision: number) => ({
    roots: roots.keys,
    delegation: roots.seal("application/vnd.apiv3.channel-policy.v1+json", {
        version: 1,
        revision,
        expiresAt: stamp(48),
        policies: [policy],
    }),
});

const bundle = await save("delegation", delegate(content ? 2 : 1));

const head = (sequence: number, operation: "publish" | "renew" | "pause", offset = 0) =>
    channel.seal(type, {
        ...scope,
        sequence,
        operation,
        releaseId,
        authorizationSha256: sha(releaseId),
        issuedAt: stamp(offset),
        expiresAt: stamp(offset + 24),
        index,
    });

await save("head", head(1, "publish"));

if (!content) {
    await save("rotated", delegate(2));
    await save("renewed", head(2, "renew"));
    await save("paused", head(3, "pause"));
    await save("expired", head(4, "pause", -25));
}

const manifest = {
    org,
    project: "app",
    channel: "stable",
    hash: index.sha256,
    delegation: bundle.sha256,
    origin,
    content,
};
export type Manifest = typeof manifest;

await save("manifest", manifest);

function appcast(file: Archive) {
    const keys = sparkleKeys
        .map((key) => `<apiv3:requiredKey scheme="${key.scheme}" keyId="${key.keyId}" />`)
        .join("\n      ");

    return Buffer.from(`<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0" xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle" xmlns:apiv3="https://better-apiv3.invalid/ns/sparkle">
  <channel>
    <title>Desktop Test</title>
    <link>https://example.test/feed</link>
    <description>Test</description>
    <language>en-US</language>
    <apiv3:publication kind="release" bundleIdentifier="org.example.desktop" deploymentId="${releaseId}" deploymentSequence="1" publicationSequence="1" publishedAt="${stamp()}" expiresAt="${stamp(24)}" />
    <apiv3:signaturePolicy scope="sparkle_feed" domain="apiv3-sparkle-v1">
      ${keys}
    </apiv3:signaturePolicy>
    <item>
      <title>1.2.3</title>
      <pubDate>${new Date(now).toUTCString()}</pubDate>
      <sparkle:version>1203</sparkle:version>
      <sparkle:shortVersionString>1.2.3</sparkle:shortVersionString>
      <sparkle:minimumSystemVersion>13.0</sparkle:minimumSystemVersion>
      <description><![CDATA[<p>Changes</p>]]></description>
      <enclosure url="https://cdn.example.test/${file.name}" length="${file.bytes}" type="application/octet-stream" sparkle:installationType="application" apiv3:sha256="${file.sha256}" sparkle:edSignature="${file.sparkleSignature}" />
    </item>
  </channel>
</rss>
`);
}
