import {
    buildSparklePauseAppcastXml,
    buildSparkleReleaseAppcastXml,
    renderSafeSparkleReleaseNotesHtml,
} from "@/modules/sparkle/xml";
import { describe, expect, it } from "vitest";

const KEYS = [
    { scheme: "ml-dsa-87" as const, keyId: "a".repeat(64) },
    { scheme: "rsa-4096" as const, keyId: "b".repeat(64) },
];

describe("Sparkle XML builder & HTML sanitizer", () => {
    it("embeds the archive signature when supplied and emits the arm64 requirement", () => {
        const publishedAt = new Date("2026-12-10T10:00:00.000Z");
        const expiresAt = new Date("2027-01-09T10:00:00.000Z");

        const baseInput = {
            feedTitle: "Demo App Updates",
            feedDescription: "macOS releases",
            feedLanguage: "zh-CN",
            feedLink: "https://updates.example.com/v3/org/demo/sparkle/stable/appcast.xml",
            bundleIdentifier: "com.example.Demo",
            deploymentId: "11111111-1111-4111-8111-111111111111",
            deploymentSequence: 4,
            publicationSequence: 9,
            releaseId: "22222222-2222-4222-8222-222222222222",
            releaseVersion: "2.1.0",
            sparkleVersion: "2100",
            shortVersionString: "2.1.0",
            minMacosVersion: "13.5",
            maxMacosVersion: null,
            arch: "arm64" as const,
            installationType: "application" as const,
            criticalUpdate: true,
            phasedRolloutIntervalSeconds: 21600,
            appleTeamId: "ABCD123456",
            notesMode: "inline_markdown" as const,
            inlineNotesMarkdown: "## Changes\n\n- Fixed `]]>` issue",
            externalNotesLinks: [],
            enclosureUrl: "https://cdn.example.com/published/p/file.zip",
            enclosureSize: 4096,
            enclosureSha256: "c".repeat(64),
            includeMirrorsExtension: true,
            mirrors: [
                { url: "https://m2.example.com/file.zip", sha256: "c".repeat(64) },
                { url: "https://m1.example.com/file.zip", sha256: "c".repeat(64) },
            ],
            requiredKeys: KEYS,
            publishedAt,
            expiresAt,
        };

        const run1 = buildSparkleReleaseAppcastXml(baseInput);
        const run2 = buildSparkleReleaseAppcastXml({
            ...baseInput,
            mirrors: [...baseInput.mirrors].reverse(),
            requiredKeys: [...KEYS].reverse(),
        });

        expect(run1.sha256).toBe(run2.sha256);
        expect(run1.xml).toBe(run2.xml);
        expect(run1.xml).not.toContain("SUPublicEDKey");
        expect(run1.xml).not.toContain("sparkle:edSignature");
        const edSignature = Buffer.alloc(64, 7).toString("base64");
        const signed = buildSparkleReleaseAppcastXml({ ...baseInput, edSignature });
        expect(signed.xml).toContain(`sparkle:edSignature="${edSignature}"`);
        expect(signed.sha256).not.toBe(run1.sha256);
        expect(() =>
            buildSparkleReleaseAppcastXml({
                ...baseInput,
                edSignature: Buffer.alloc(65).toString("base64"),
            }),
        ).toThrow();
        expect(run1.xml).toContain(
            "<sparkle:hardwareRequirements>arm64</sparkle:hardwareRequirements>",
        );
        expect(run1.xml).toContain("<sparkle:criticalUpdate />");
        expect(run1.xml).toContain(
            "<sparkle:phasedRolloutInterval>21600</sparkle:phasedRolloutInterval>",
        );
        expect(run1.xml).toContain("<apiv3:mirrors>");
        expect(run1.xml).toContain('apiv3:appleTeamId="ABCD123456"');
        expect(run1.xml).toContain("]]&gt;");

        const x64 = buildSparkleReleaseAppcastXml({
            ...baseInput,
            arch: "x64",
            notesMode: "external_html",
            externalNotesLinks: [
                {
                    locale: "en-US",
                    url: "https://updates.example.com/v3/org/demo/sparkle/notes/rel/en-US.html",
                },
                {
                    locale: "zh-CN",
                    url: "https://updates.example.com/v3/org/demo/sparkle/notes/rel/zh-CN.html",
                },
            ],
        });
        expect(x64.xml).not.toContain("<sparkle:hardwareRequirements>");
        expect(x64.xml).toContain('<sparkle:releaseNotesLink xml:lang="en-US">');
        expect(x64.xml).toContain('<sparkle:releaseNotesLink xml:lang="zh-CN">');
    });

    it("builds pause appcast with zero items and sanitizes dangerous HTML in release notes", () => {
        const pause = buildSparklePauseAppcastXml({
            feedTitle: "Demo App Updates",
            feedDescription: "Paused",
            feedLanguage: "zh-CN",
            feedLink: "https://updates.example.com/v3/org/demo/sparkle/stable/appcast.xml",
            bundleIdentifier: "com.example.Demo",
            deploymentId: "11111111-1111-4111-8111-111111111111",
            deploymentSequence: 5,
            publicationSequence: 10,
            requiredKeys: KEYS,
            publishedAt: new Date("2026-12-10T10:00:00.000Z"),
            expiresAt: new Date("2027-01-09T10:00:00.000Z"),
        });
        expect(pause.xml).not.toContain("<item>");
        expect(pause.xml).not.toContain("SUPublicEDKey");
        expect(pause.xml).not.toContain("sparkle:edSignature");
        expect(pause.xml).toContain('kind="pause"');

        const html = renderSafeSparkleReleaseNotesHtml({
            title: "Demo App",
            version: "2.1.0",
            locale: "zh-CN",
            notesMarkdown: [
                "# Release 2.1.0",
                "",
                "<script>alert(1)</script>",
                '<iframe src="https://evil.test"></iframe>',
                '<a href="javascript:alert(1)">Click</a>',
                '<img src="https://cdn.example.com/a.png" onerror="alert(1)" />',
            ].join("\n"),
        });
        expect(html).toContain("Content-Security-Policy");
        expect(html).not.toContain("<script");
        expect(html).not.toContain("<iframe");
        expect(html).not.toContain('href="javascript:');
        expect(html).not.toContain("onerror");
    });
});
