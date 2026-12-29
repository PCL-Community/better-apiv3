import { renderMarkdown } from "@/lib/markdown";
import { releaseMarkdown } from "@/lib/release-notes";
import { createHash } from "node:crypto";
import { z } from "zod";

const httpsUrlSchema = z.url().refine((value) => value.startsWith("https://"), {
    message: "必须使用 HTTPS URL",
});
const publicPageUrlSchema = z
    .url()
    .refine(
        (value) =>
            value.startsWith("https://")
            || (process.env.NODE_ENV !== "production"
                && (value.startsWith("http://localhost") || value.startsWith("http://127.0.0.1"))),
        {
            message: "必须使用 HTTPS URL",
        },
    );
const sha256Schema = z.string().regex(/^[0-9a-f]{64}$/);
const macosVersionSchema = z.string().regex(/^\d+\.\d+(?:\.\d+)?$/);

export const SparkleNotesModeSchema = z.enum(["inline_markdown", "external_html"]);
export const SparkleInstallationTypeSchema = z.enum(["application", "package"]);

export const SparkleMirrorItemSchema = z.object({
    url: httpsUrlSchema,
    sha256: sha256Schema,
});

export const SparkleExternalNoteLinkSchema = z.object({
    locale: z.string().min(2).max(35),
    url: publicPageUrlSchema,
});

export const BuildSparkleReleaseAppcastInputSchema = z.object({
    feedTitle: z.string().trim().min(1).max(200),
    feedDescription: z.string().max(2000),
    feedLanguage: z.string().min(2).max(35),
    feedLink: publicPageUrlSchema,
    bundleIdentifier: z.string().regex(/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/),
    deploymentId: z.uuid(),
    deploymentSequence: z.number().int().positive(),
    publicationSequence: z.number().int().positive(),
    releaseId: z.uuid(),
    releaseVersion: z.string().min(1).max(64),
    sparkleVersion: z.string().trim().min(1).max(64),
    shortVersionString: z.string().trim().min(1).max(64),
    minMacosVersion: macosVersionSchema.nullable(),
    maxMacosVersion: macosVersionSchema.nullable(),
    arch: z.enum(["x64", "arm64", "universal"]),
    installationType: SparkleInstallationTypeSchema,
    criticalUpdate: z.boolean(),
    phasedRolloutIntervalSeconds: z.number().int().positive().nullable(),
    appleTeamId: z
        .string()
        .regex(/^[A-Z0-9]{10}$/)
        .nullable(),
    notesMode: SparkleNotesModeSchema,
    inlineNotesMarkdown: z.string(),
    externalNotesLinks: z.array(SparkleExternalNoteLinkSchema),
    enclosureUrl: httpsUrlSchema,
    enclosureSize: z.number().int().positive(),
    enclosureSha256: sha256Schema,
    edSignature: z
        .base64()
        .length(88)
        .refine((value) => Buffer.from(value, "base64").length === 64)
        .optional(),
    includeMirrorsExtension: z.boolean(),
    mirrors: z.array(SparkleMirrorItemSchema),
    requiredKeys: z
        .array(
            z.object({
                scheme: z.enum(["ml-dsa-87", "rsa-4096"]),
                keyId: sha256Schema,
            }),
        )
        .min(2),
    publishedAt: z.date(),
    expiresAt: z.date(),
});

export const BuildSparklePauseAppcastInputSchema = z.object({
    feedTitle: z.string().trim().min(1).max(200),
    feedDescription: z.string().max(2000),
    feedLanguage: z.string().min(2).max(35),
    feedLink: publicPageUrlSchema,
    bundleIdentifier: z.string().regex(/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/),
    deploymentId: z.uuid(),
    deploymentSequence: z.number().int().positive(),
    publicationSequence: z.number().int().positive(),
    requiredKeys: z
        .array(
            z.object({
                scheme: z.enum(["ml-dsa-87", "rsa-4096"]),
                keyId: sha256Schema,
            }),
        )
        .min(2),
    publishedAt: z.date(),
    expiresAt: z.date(),
});

export type BuildSparkleReleaseAppcastInput = z.infer<typeof BuildSparkleReleaseAppcastInputSchema>;
export type BuildSparklePauseAppcastInput = z.infer<typeof BuildSparklePauseAppcastInputSchema>;

function escapeXml(value: string): string {
    return value
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&apos;");
}

function escapeCdata(value: string): string {
    return value.replace(/]]>/g, "]]]]><![CDATA[>");
}

function formatRfc2822(date: Date): string {
    return date.toUTCString();
}

export function renderSafeSparkleReleaseNotesHtml(input: {
    title: string;
    version: string;
    notesMarkdown: string;
    locale: string;
}): string {
    const safeBody = renderMarkdown(releaseMarkdown(input.notesMarkdown));
    const titleText = escapeXml(`${input.title} ${input.version}`);
    const langAttr = escapeXml(input.locale);
    return [
        "<!doctype html>",
        `<html lang="${langAttr}">`,
        "<head>",
        `<meta charset="utf-8" />`,
        `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'" />`,
        `<title>${titleText}</title>`,
        `<style>body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;line-height:1.55;margin:16px;color:#1f2328}pre,code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;background:#f6f8fa;border-radius:4px}pre{padding:10px;overflow-x:auto}code{padding:2px 4px}</style>`,
        "</head>",
        "<body>",
        safeBody,
        "</body>",
        "</html>",
        "",
    ].join("\n");
}

function renderSignaturePolicyElements(
    requiredKeys: Array<{ scheme: "ml-dsa-87" | "rsa-4096"; keyId: string }>,
): string[] {
    const sorted = [...requiredKeys].sort((a, b) =>
        `${a.scheme}:${a.keyId}`.localeCompare(`${b.scheme}:${b.keyId}`),
    );
    return [
        `    <apiv3:signaturePolicy scope="sparkle_feed" domain="apiv3-sparkle-v1">`,
        ...sorted.map(
            (key) =>
                `      <apiv3:requiredKey scheme="${escapeXml(key.scheme)}" keyId="${escapeXml(key.keyId)}" />`,
        ),
        `    </apiv3:signaturePolicy>`,
    ];
}

export function buildSparkleReleaseAppcastXml(input: BuildSparkleReleaseAppcastInput): {
    xml: string;
    bytes: Uint8Array;
    sha256: string;
    signaturePolicy: {
        scope: "sparkle_feed";
        domain: "apiv3-sparkle-v1";
        required: Array<{ scheme: "ml-dsa-87" | "rsa-4096"; keyId: string }>;
    };
} {
    const parsed = BuildSparkleReleaseAppcastInputSchema.parse(input);
    const sortedMirrors = [...parsed.mirrors].sort((a, b) => a.url.localeCompare(b.url));
    const sortedNotesLinks = [...parsed.externalNotesLinks].sort((a, b) =>
        a.locale.localeCompare(b.locale),
    );
    const sortedKeys = [...parsed.requiredKeys].sort((a, b) =>
        `${a.scheme}:${a.keyId}`.localeCompare(`${b.scheme}:${b.keyId}`),
    );

    const lines: string[] = [
        `<?xml version="1.0" encoding="utf-8"?>`,
        `<rss version="2.0" xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:apiv3="https://better-apiv3.invalid/ns/sparkle">`,
        `  <channel>`,
        `    <title>${escapeXml(parsed.feedTitle)}</title>`,
        `    <link>${escapeXml(parsed.feedLink)}</link>`,
        `    <description>${escapeXml(parsed.feedDescription)}</description>`,
        `    <language>${escapeXml(parsed.feedLanguage)}</language>`,
        `    <apiv3:publication kind="release" bundleIdentifier="${escapeXml(parsed.bundleIdentifier)}" deploymentId="${escapeXml(
            parsed.deploymentId,
        )}" deploymentSequence="${parsed.deploymentSequence}" publicationSequence="${parsed.publicationSequence}" publishedAt="${escapeXml(
            parsed.publishedAt.toISOString(),
        )}" expiresAt="${escapeXml(parsed.expiresAt.toISOString())}" />`,
        ...renderSignaturePolicyElements(sortedKeys),
        `    <item>`,
        `      <title>${escapeXml(parsed.releaseVersion)}</title>`,
        `      <pubDate>${escapeXml(formatRfc2822(parsed.publishedAt))}</pubDate>`,
        `      <sparkle:version>${escapeXml(parsed.sparkleVersion)}</sparkle:version>`,
        `      <sparkle:shortVersionString>${escapeXml(parsed.shortVersionString)}</sparkle:shortVersionString>`,
    ];

    if (parsed.minMacosVersion) {
        lines.push(
            `      <sparkle:minimumSystemVersion>${escapeXml(parsed.minMacosVersion)}</sparkle:minimumSystemVersion>`,
        );
    }
    if (parsed.maxMacosVersion) {
        lines.push(
            `      <sparkle:maximumSystemVersion>${escapeXml(parsed.maxMacosVersion)}</sparkle:maximumSystemVersion>`,
        );
    }
    if (parsed.arch === "arm64") {
        lines.push(`      <sparkle:hardwareRequirements>arm64</sparkle:hardwareRequirements>`);
    }
    if (parsed.criticalUpdate) {
        lines.push(`      <sparkle:criticalUpdate />`);
    }
    if (parsed.phasedRolloutIntervalSeconds !== null) {
        lines.push(
            `      <sparkle:phasedRolloutInterval>${parsed.phasedRolloutIntervalSeconds}</sparkle:phasedRolloutInterval>`,
        );
    }

    if (parsed.notesMode === "external_html") {
        for (const noteLink of sortedNotesLinks) {
            lines.push(
                `      <sparkle:releaseNotesLink xml:lang="${escapeXml(noteLink.locale)}">${escapeXml(
                    noteLink.url,
                )}</sparkle:releaseNotesLink>`,
            );
        }
    } else {
        const inlineHtml = renderMarkdown(releaseMarkdown(parsed.inlineNotesMarkdown));
        lines.push(`      <description><![CDATA[${escapeCdata(inlineHtml)}]]></description>`);
    }

    const enclosureAttrs = [
        `url="${escapeXml(parsed.enclosureUrl)}"`,
        `length="${parsed.enclosureSize}"`,
        `type="application/octet-stream"`,
        `sparkle:installationType="${escapeXml(parsed.installationType)}"`,
        `apiv3:sha256="${escapeXml(parsed.enclosureSha256)}"`,
    ];
    if (parsed.edSignature) {
        enclosureAttrs.push(`sparkle:edSignature="${escapeXml(parsed.edSignature)}"`);
    }
    if (parsed.appleTeamId) {
        enclosureAttrs.push(`apiv3:appleTeamId="${escapeXml(parsed.appleTeamId)}"`);
    }
    lines.push(`      <enclosure ${enclosureAttrs.join(" ")} />`);

    if (parsed.includeMirrorsExtension && sortedMirrors.length > 0) {
        lines.push(`      <apiv3:mirrors>`);
        for (const mirror of sortedMirrors) {
            lines.push(
                `        <apiv3:mirror url="${escapeXml(mirror.url)}" sha256="${escapeXml(mirror.sha256)}" />`,
            );
        }
        lines.push(`      </apiv3:mirrors>`);
    }

    lines.push(`    </item>`, `  </channel>`, `</rss>`, "");

    const xml = lines.join("\n");
    const bytes = new TextEncoder().encode(xml);
    return {
        xml,
        bytes,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        signaturePolicy: {
            scope: "sparkle_feed",
            domain: "apiv3-sparkle-v1",
            required: sortedKeys.map((key) => ({ scheme: key.scheme, keyId: key.keyId })),
        },
    };
}

export function buildSparklePauseAppcastXml(input: BuildSparklePauseAppcastInput): {
    xml: string;
    bytes: Uint8Array;
    sha256: string;
    signaturePolicy: {
        scope: "sparkle_feed";
        domain: "apiv3-sparkle-v1";
        required: Array<{ scheme: "ml-dsa-87" | "rsa-4096"; keyId: string }>;
    };
} {
    const parsed = BuildSparklePauseAppcastInputSchema.parse(input);
    const sortedKeys = [...parsed.requiredKeys].sort((a, b) =>
        `${a.scheme}:${a.keyId}`.localeCompare(`${b.scheme}:${b.keyId}`),
    );
    const lines: string[] = [
        `<?xml version="1.0" encoding="utf-8"?>`,
        `<rss version="2.0" xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:apiv3="https://better-apiv3.invalid/ns/sparkle">`,
        `  <channel>`,
        `    <title>${escapeXml(parsed.feedTitle)}</title>`,
        `    <link>${escapeXml(parsed.feedLink)}</link>`,
        `    <description>${escapeXml(parsed.feedDescription)}</description>`,
        `    <language>${escapeXml(parsed.feedLanguage)}</language>`,
        `    <apiv3:publication kind="pause" bundleIdentifier="${escapeXml(parsed.bundleIdentifier)}" deploymentId="${escapeXml(
            parsed.deploymentId,
        )}" deploymentSequence="${parsed.deploymentSequence}" publicationSequence="${parsed.publicationSequence}" publishedAt="${escapeXml(
            parsed.publishedAt.toISOString(),
        )}" expiresAt="${escapeXml(parsed.expiresAt.toISOString())}" />`,
        ...renderSignaturePolicyElements(sortedKeys),
        `  </channel>`,
        `</rss>`,
        "",
    ];
    const xml = lines.join("\n");
    const bytes = new TextEncoder().encode(xml);
    return {
        xml,
        bytes,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        signaturePolicy: {
            scope: "sparkle_feed",
            domain: "apiv3-sparkle-v1",
            required: sortedKeys.map((key) => ({ scheme: key.scheme, keyId: key.keyId })),
        },
    };
}
