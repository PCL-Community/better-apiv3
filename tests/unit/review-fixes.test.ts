import { decryptSecret, encryptSecret } from "@/infrastructure/crypto/secrets";
import { sanitizeRequestId } from "@/infrastructure/http/middleware";
import { isBlockedHostnameSyntax, isBlockedIpAddress } from "@/infrastructure/http/ssrf";
import { normalizeProjectLocale } from "@/infrastructure/i18n/locales";
import { verifyManifestSignature } from "@/infrastructure/signing/manifest";
import { detectArtifactFormat, validateArtifactFormat } from "@/infrastructure/storage/formats";
import { describe, expect, it } from "vitest";
import { diffPublicOpenApi } from "../../scripts/check-openapi-compat";

describe("review fixes unit tests", () => {
    describe("normalizeProjectLocale prototype safety (M2)", () => {
        it("rejects Object.prototype property names", () => {
            expect(normalizeProjectLocale("constructor")).toBeNull();
            expect(normalizeProjectLocale("__proto__")).toBeNull();
            expect(normalizeProjectLocale("toString")).toBeNull();
            expect(normalizeProjectLocale("valueOf")).toBeNull();
            expect(normalizeProjectLocale("hasOwnProperty")).toBeNull();
        });

        it("canonicalizes standard locales", () => {
            expect(normalizeProjectLocale("zh_cn")).toBe("zh-CN");
            expect(normalizeProjectLocale("en-us")).toBe("en-US");
            expect(normalizeProjectLocale("zh-Hans")).toBe("zh-Hans");
        });
    });

    describe("decryptSecret authTag/IV enforcement (M5)", () => {
        it("round-trips valid secrets and rejects truncated tag or bad IV length", () => {
            const encrypted = encryptSecret("super-secret-value");
            expect(decryptSecret(encrypted)).toBe("super-secret-value");

            const payload = encrypted.slice("enc:v1:".length);
            const [ivPart, tagPart, dataPart] = payload.split(".");
            const truncatedTag = Buffer.from(tagPart!, "base64url")
                .subarray(0, 8)
                .toString("base64url");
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
            const bytes = Buffer.from('{"schemaVersion":1}', "utf8");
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
                    expect.stringContaining('request enum value "b" removed'),
                    expect.stringContaining("request type narrowed"),
                    expect.stringContaining("response type changed"),
                    expect.stringContaining('new response enum value "failed" added'),
                ]),
            );
        });
    });
});
