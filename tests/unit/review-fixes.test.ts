import { decryptSecret, encryptSecret } from "@/infrastructure/crypto/secrets";
import { sanitizeRequestId } from "@/infrastructure/http/middleware";
import { isBlockedHostnameSyntax, isBlockedIpAddress } from "@/infrastructure/http/ssrf";
import { normalizeLocale } from "@/infrastructure/i18n/locales";
import { verifyManifestSignature } from "@/infrastructure/signing/manifest";
import {
    detectArtifactFormat,
    parseBsdiffHeader,
    validateArtifactFormat,
} from "@/infrastructure/storage/formats";
import { describe, expect, it } from "vitest";
import { diffPublicOpenApi } from "../../scripts/check-openapi-compat";

describe("review fixes unit tests", () => {
    describe("normalizeLocale prototype safety (M2)", () => {
        it("rejects Object.prototype property names", () => {
            expect(normalizeLocale("constructor")).toBeNull();
            expect(normalizeLocale("__proto__")).toBeNull();
            expect(normalizeLocale("toString")).toBeNull();
            expect(normalizeLocale("valueOf")).toBeNull();
            expect(normalizeLocale("hasOwnProperty")).toBeNull();
        });

        it("canonicalizes standard locales", () => {
            expect(normalizeLocale("zh_cn")).toBe("zh-CN");
            expect(normalizeLocale("en-us")).toBe("en-US");
            expect(normalizeLocale("zh-Hans")).toBe("zh-CN");
        });
    });

    describe("parseBsdiffHeader (H11)", () => {
        function writeOfft(buf: Uint8Array, offset: number, value: bigint, negative = false): void {
            let v = value;
            for (let i = 0; i < 8; i += 1) {
                buf[offset + i] = Number(v & 0xffn);
                v >>= 8n;
            }
            if (negative) {
                buf[offset + 7]! |= 0x80;
            }
        }

        it("parses valid BSDIFF40 header", () => {
            const head = new Uint8Array(32);
            head.set(Buffer.from("BSDIFF40", "ascii"), 0);
            writeOfft(head, 8, 128n);
            writeOfft(head, 16, 256n);
            writeOfft(head, 24, 4096n);
            expect(parseBsdiffHeader(head)).toEqual({
                ctrlLen: 128,
                diffLen: 256,
                newSize: 4096,
            });
        });

        it("rejects truncated, wrong magic, negative, or overflowing headers", () => {
            expect(parseBsdiffHeader(new Uint8Array(16))).toBeNull();

            const wrongMagic = new Uint8Array(32);
            wrongMagic.set(Buffer.from("NOTBSDIF", "ascii"), 0);
            expect(parseBsdiffHeader(wrongMagic)).toBeNull();

            const negative = new Uint8Array(32);
            negative.set(Buffer.from("BSDIFF40", "ascii"), 0);
            writeOfft(negative, 8, 10n, true);
            writeOfft(negative, 16, 10n);
            writeOfft(negative, 24, 100n);
            expect(parseBsdiffHeader(negative)).toBeNull();

            const overflow = new Uint8Array(32);
            overflow.set(Buffer.from("BSDIFF40", "ascii"), 0);
            writeOfft(overflow, 8, 10n);
            writeOfft(overflow, 16, 10n);
            writeOfft(overflow, 24, BigInt(Number.MAX_SAFE_INTEGER) + 10n);
            expect(parseBsdiffHeader(overflow)).toBeNull();
        });
    });

    describe("decryptSecret authTag/IV enforcement (M5)", () => {
        it("round-trips valid secrets and rejects truncated tag or bad IV length", () => {
            const encrypted = encryptSecret("super-secret-value");
            expect(decryptSecret(encrypted)).toBe("super-secret-value");

            const payload = encrypted.slice("enc:v1:".length);
            const [ivPart, tagPart, dataPart] = payload.split(".");
            const truncatedTag = Buffer.from(tagPart!, "base64url").subarray(0, 8).toString(
                "base64url");
            expect(() => decryptSecret(`enc:v1:${ivPart}.${truncatedTag}.${dataPart}`)).toThrow(
                /Invalid secret IV or auth tag length/,
            );

            const shortIv = Buffer.from(ivPart!, "base64url").subarray(0, 8).toString("base64url");
            expect(() => decryptSecret(`enc:v1:${shortIv}.${tagPart}.${dataPart}`)).toThrow(
                /Invalid secret IV or auth tag length/,
            );
        });
    });

    describe("verifyManifestSignature malformed key safety (L2)", () => {
        it("returns false instead of throwing on malformed SPKI DER or signature", () => {
            const bytes = Buffer.from("{\"schemaVersion\":1}", "utf8");
            expect(
                verifyManifestSignature({
                    bytes,
                    scheme: "rsa-4096",
                    publicKeyDer: "not-valid-der!!!",
                    signatureBase64: Buffer.from("bad-sig").toString("base64"),
                }),
            ).toBe(false);
            expect(
                verifyManifestSignature({
                    bytes,
                    scheme: "ml-dsa-87",
                    publicKeyDer: Buffer.from("corrupted").toString("base64"),
                    signatureBase64: Buffer.from("bad-sig").toString("base64"),
                }),
            ).toBe(false);
        });
    });

    describe("sanitizeRequestId (L1)", () => {
        it("keeps valid request IDs and replaces invalid ones", () => {
            expect(sanitizeRequestId("req_123-abc.456")).toBe("req_123-abc.456");
            const generatedFromEmpty = sanitizeRequestId("   ");
            expect(generatedFromEmpty).toMatch(/^[0-9a-f-]{36}$/);
            const generatedFromControl = sanitizeRequestId("bad\r\nid");
            expect(generatedFromControl).not.toBe("bad\r\nid");
            const generatedFromLong = sanitizeRequestId("a".repeat(200));
            expect(generatedFromLong.length).toBe(36);
        });
    });

    describe("SSRF guards (C2)", () => {
        it("blocks loopback, private, CGNAT, link-local, metadata, and IPv4-mapped IPv6", () => {
            expect(isBlockedIpAddress("127.0.0.1")).toBe(true);
            expect(isBlockedIpAddress("10.0.0.1")).toBe(true);
            expect(isBlockedIpAddress("172.16.5.10")).toBe(true);
            expect(isBlockedIpAddress("192.168.1.1")).toBe(true);
            expect(isBlockedIpAddress("100.64.0.1")).toBe(true);
            expect(isBlockedIpAddress("169.254.169.254")).toBe(true);
            expect(isBlockedIpAddress("::1")).toBe(true);
            expect(isBlockedIpAddress("::ffff:127.0.0.1")).toBe(true);
            expect(isBlockedIpAddress("::ffff:169.254.169.254")).toBe(true);
            expect(isBlockedIpAddress("fe80::1")).toBe(true);
            expect(isBlockedIpAddress("fc00::1")).toBe(true);
            expect(isBlockedIpAddress("1.1.1.1")).toBe(false);
            expect(isBlockedIpAddress("2606:4700:4700::1111")).toBe(false);
        });

        it("blocks reserved hostnames and obfuscated IPv4 hostnames", () => {
            expect(isBlockedHostnameSyntax("localhost")).toBe(true);
            expect(isBlockedHostnameSyntax("foo.localhost")).toBe(true);
            expect(isBlockedHostnameSyntax("service.local")).toBe(true);
            expect(isBlockedHostnameSyntax("metadata.google.internal")).toBe(true);
            expect(isBlockedHostnameSyntax("2130706433")).toBe(true);
            expect(isBlockedHostnameSyntax("0x7f000001")).toBe(true);
            expect(isBlockedHostnameSyntax("cdn.example.com")).toBe(false);
        });
    });

    describe("artifact format detection & validation (M7 + PCL-CE)", () => {
        it("rejects fake .zip/.tar.gz files with invalid magic bytes", () => {
            const plainText = Buffer.from("not an archive", "utf8");
            expect(detectArtifactFormat("app.zip", plainText)).toBeNull();
            expect(detectArtifactFormat("app.tar.gz", plainText)).toBeNull();
            expect(detectArtifactFormat("app.tgz", plainText)).toBeNull();

            const zipMagic = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00]);
            expect(detectArtifactFormat("app.zip", zipMagic)).toBe("zip");

            const gzipMagic = new Uint8Array([0x1f, 0x8b, 0x08, 0x00]);
            expect(detectArtifactFormat("app.tar.gz", gzipMagic)).toBe("tar_gz");
        });

        it("explicitly validates tar-gz targets require tar_gz format", () => {
            expect(validateArtifactFormat("tar-gz", "tar_gz")).toBeNull();
            expect(validateArtifactFormat("tar-gz", "single_file")).not.toBeNull();
            expect(validateArtifactFormat("tar-gz", "zip")).not.toBeNull();
        });
    });

    describe("clean v1 manifest contract", () => {
        it(
            "builds and validates release and pause manifests with camelCase fields and single asset",
            async () => {
                const {
                    ManifestSchema,
                    PauseManifestSchema,
                    buildPauseManifest,
                    buildReleaseManifest,
                } = await import("@/modules/publishing/manifest");

                const baseSha = "a".repeat(64);
                const targetSha = "b".repeat(64);
                const patchSha = "c".repeat(64);
                const keyId = "d".repeat(64);
                const now = new Date("2026-05-01T00:00:00.000Z");
                const expiresAt = new Date("2026-05-31T00:00:00.000Z");

                const built = buildReleaseManifest({
                    deploymentId: "11111111-1111-4111-8111-111111111111",
                    deploymentSequence: 1,
                    publicationSequence: 1,
                    releaseId: "22222222-2222-4222-8222-222222222222",
                    releaseVersion: "1.2.3",
                    releaseVersionCode: 10203,
                    releaseCreatedAt: now,
                    channelSlug: "stable",
                    target: {
                        platform: "windows",
                        arch: "x64",
                        packageFormat: "portable",
                        delivery: "direct",
                    },
                    artifact: {
                        fileName: "PCL.Launcher.exe",
                        format: "single_file",
                        sha256: targetSha,
                        size: 2048,
                    },
                    downloads: ["https://cdn.example.com/PCL.Launcher.exe"],
                    patches: [
                        {
                            name: `${baseSha}_${targetSha}.patch`,
                            sha256: patchSha,
                            size: 256,
                            baseSha256: baseSha,
                            targetSha256: targetSha,
                            urls: ["https://cdn.example.com/patches/a_b.patch"],
                        },
                    ],
                    keys: [
                        { scheme: "ml-dsa-87", keyId },
                        { scheme: "rsa-4096", keyId },
                    ],
                    expiresAt,
                    changelog: "Release notes",
                    preparedAt: now,
                });

                expect(built.json.schemaVersion).toBe(1);
                expect(built.json.target.packageFormat).toBe("portable");
                expect(built.json.asset.fileName).toBe("PCL.Launcher.exe");
                expect(built.json.asset.releasedAt).toBe(now.toISOString());
                expect(built.json.asset.patches).toHaveLength(1);
                expect(built.json.asset.patches[0]?.urls).toEqual([
                    "https://cdn.example.com/patches/a_b.patch",
                ]);
                expect("patchBaseUrl" in built.json).toBe(false);
                expect("assets" in built.json).toBe(false);

                // Reject patch whose name does not match baseSha256_targetSha256.patch
                const badPatch = structuredClone(built.json);
                badPatch.asset.patches[0]!.name = `${"f".repeat(64)}_${targetSha}.patch`;
                expect(ManifestSchema.safeParse(badPatch).success).toBe(false);

                const paused = buildPauseManifest({
                    deploymentId: "33333333-3333-4333-8333-333333333333",
                    deploymentSequence: 2,
                    publicationSequence: 2,
                    channelSlug: "stable",
                    target: {
                        platform: "macos",
                        arch: "arm64",
                        packageFormat: "macos-app",
                    },
                    keys: [
                        { scheme: "ml-dsa-87", keyId },
                        { scheme: "rsa-4096", keyId },
                    ],
                    expiresAt,
                    preparedAt: now,
                });
                const parsedPause = PauseManifestSchema.parse(
                    JSON.parse(new TextDecoder().decode(paused.bytes)),
                );
                expect(parsedPause.schemaVersion).toBe(1);
                expect(parsedPause.paused).toBe(true);
                expect(parsedPause.target.packageFormat).toBe("macos-app");
                expect(parsedPause.asset).toBeNull();
            },
        );
    });

    describe("diffPublicOpenApi (M11)", () => {
        it("detects OpenAPI 3.1 nullable array type changes and enum breaking changes", () => {
            const baseDoc = {
                paths: {
                    "/v3/test": {
                        post: {
                            requestBody: {
                                content: {
                                    "application/json": {
                                        schema: {
                                            type: "object",
                                            properties: {
                                                mode: { type: "string", enum: ["a", "b"] },
                                                tag: { type: ["string", "null"] },
                                            },
                                        },
                                    },
                                },
                            },
                            responses: {
                                "200": {
                                    content: {
                                        "application/json": {
                                            schema: {
                                                type: "object",
                                                properties: {
                                                    name: { type: "string" },
                                                    state: { type: "string", enum: ["ok"] },
                                                },
                                            },
                                        },
                                    },
                                },
                            },
                        },
                    },
                },
            };

            const nextDoc = {
                paths: {
                    "/v3/test": {
                        post: {
                            requestBody: {
                                content: {
                                    "application/json": {
                                        schema: {
                                            type: "object",
                                            properties: {
                                                mode: { type: "string", enum: ["a"] },
                                                tag: { type: "string" },
                                            },
                                        },
                                    },
                                },
                            },
                            responses: {
                                "200": {
                                    content: {
                                        "application/json": {
                                            schema: {
                                                type: "object",
                                                properties: {
                                                    name: { type: ["string", "null"] },
                                                    state: {
                                                        type: "string",
                                                        enum: ["ok", "failed"],
                                                    },
                                                },
                                            },
                                        },
                                    },
                                },
                            },
                        },
                    },
                },
            };

            const breaking = diffPublicOpenApi(baseDoc, nextDoc);
            expect(breaking).toEqual(
                expect.arrayContaining([
                    expect.stringContaining("request enum value \"b\" removed"),
                    expect.stringContaining("request type narrowed"),
                    expect.stringContaining("response type changed"),
                    expect.stringContaining("new response enum value \"failed\" added"),
                ]),
            );
        });
    });
});
