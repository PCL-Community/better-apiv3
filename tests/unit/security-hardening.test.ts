import {
    clearPublicL1Cache,
    getOrLoadCached,
    invalidateProjectAnnouncementsCache,
} from "@/infrastructure/cache/public-cache";
import {
    decryptSecret,
    encryptSecret,
    redactEndpointUrl,
    resolveMirrorCredentials,
    splitMirrorEndpoint,
} from "@/infrastructure/crypto/secrets";
import { ApiError } from "@/infrastructure/http/errors";
import { consumeRateLimit, resetLocalRateLimits } from "@/infrastructure/http/rate-limit";
import { getMetrics, normalizeRoutePath } from "@/infrastructure/metrics";
import { computeAnnouncementCacheMaxAge } from "@/modules/announcements/queries";
import {
    findDuplicateJsonKeys,
    validateImportedManifest,
} from "@/modules/publishing/import-validator";
import { diffPublicOpenApi } from "../../scripts/check-openapi-compat";
import { beforeEach, describe, expect, it } from "vitest";

describe("P5 security & reliability hardening unit tests", () => {
    beforeEach(() => {
        clearPublicL1Cache();
        resetLocalRateLimits();
    });

    describe("mirror credential encryption & redaction", () => {
        it("encrypts and decrypts secrets with AES-256-GCM and rejects tampering", () => {
            const ciphertext = encryptSecret("super-secret-pass");
            expect(ciphertext.startsWith("enc:v1:")).toBe(true);
            expect(ciphertext).not.toContain("super-secret-pass");
            expect(decryptSecret(ciphertext)).toBe("super-secret-pass");

            // Tampering with ciphertext payload must fail GCM auth tag verification
            const tampered = `${ciphertext.slice(0, -2)}AA`;
            expect(() => decryptSecret(tampered)).toThrow();
            expect(() => decryptSecret("plain:secret")).toThrow();
        });

        it("splits credentials out of FTPS/SFTP endpoints and resolves them back", () => {
            const split = splitMirrorEndpoint(
                "sftp://deploy:p%40ssword!@mirror.example.com:2222/releases");
            expect(split.hasCredentials).toBe(true);
            expect(split.sanitizedEndpoint).toBe("sftp://mirror.example.com:2222/releases");
            expect(split.sanitizedEndpoint).not.toContain("deploy");
            expect(split.sanitizedEndpoint).not.toContain("p%40ssword");
            expect(split.credentialsEncrypted).toMatch(/^enc:v1:/);

            const resolved = resolveMirrorCredentials({
                endpoint: split.sanitizedEndpoint,
                credentialsEncrypted: split.credentialsEncrypted,
            });
            expect(resolved).toEqual({
                username: "deploy",
                password: "p@ssword!",
            });

            expect(redactEndpointUrl("ftps://user:secret@ftp.example.com")).toBe(
                "ftps://ftp.example.com",
            );
            expect(redactEndpointUrl(null)).toBeNull();
        });
    });

    describe("announcement dynamic cache max-age", () => {
        it("clamps max-age to the next visibility boundary", () => {
            const now = new Date("2026-01-01T00:00:00.000Z");
            expect(computeAnnouncementCacheMaxAge(null, now, 60)).toBe(60);
            expect(
                computeAnnouncementCacheMaxAge(new Date("2026-01-01T00:05:00.000Z"), now, 60),
            ).toBe(60);
            expect(
                computeAnnouncementCacheMaxAge(new Date("2026-01-01T00:00:17.000Z"), now, 60),
            ).toBe(17);
            expect(
                computeAnnouncementCacheMaxAge(new Date("2025-12-31T23:59:59.000Z"), now, 60),
            ).toBe(1);
        });
    });

    describe("manifest import strict validator", () => {
        it("detects duplicate JSON keys at root and nested levels", () => {
            const dupRoot = findDuplicateJsonKeys("{\"a\": 1, \"b\": 2, \"a\": 3}");
            expect(dupRoot).toHaveLength(1);
            expect(dupRoot[0]?.path).toBe("a");

            const dupNested = findDuplicateJsonKeys("{\"assets\":[{\"file_name\":\"a\",\"file_name\":\"b\"}]}");
            expect(dupNested).toHaveLength(1);
            expect(dupNested[0]?.path).toBe("assets[0].file_name");
        });

        it("accepts a valid v2 manifest and rejects security/consistency violations", () => {
            const valid = JSON.stringify({
                schema_version: 2,
                changelog: "## 1.0.0\n- Fixed bug",
                assets: [
                    {
                        file_name: "app.exe",
                        downloads: [
                            { url: "https://cdn.example.com/app.exe" },
                            { url: "https://mirror.example.com/app.exe" },
                        ],
                    },
                ],
                patch_meta: {
                    "app.exe": { from: "0.9.0" },
                },
            });
            expect(validateImportedManifest(valid)).toEqual([]);

            // NUL byte
            expect(validateImportedManifest("{\"assets\":[]}\u0000").length).toBeGreaterThan(0);

            // Non-HTTPS URL, duplicate URL, duplicate file_name, dangling patch_meta, XSS changelog
            const bad = JSON.stringify({
                schema_version: 2,
                changelog: "<script>alert(1)</script>",
                assets: [
                    {
                        file_name: "app.exe",
                        downloads: [
                            "http://insecure.example.com/app.exe",
                            "https://cdn.example.com/app.exe",
                            "https://cdn.example.com/app.exe",
                        ],
                    },
                    {
                        file_name: "app.exe",
                        downloads: [],
                    },
                ],
                patch_meta: {
                    "missing.exe": { from: "0.9.0" },
                },
            });
            const errors = validateImportedManifest(bad);
            expect(errors.some((e) => e.message.includes("https://"))).toBe(true);
            expect(errors.some((e) => e.message.includes("重复的下载地址"))).toBe(true);
            expect(errors.some((e) => e.message.includes("重复的 file_name"))).toBe(true);
            expect(errors.some((e) => e.path === "patch_meta.missing.exe")).toBe(true);
            expect(errors.some((e) => e.path === "changelog")).toBe(true);

            // Oversized changelog (> 100 KiB)
            const bigChangelog = JSON.stringify({
                schema_version: 2,
                changelog: "x".repeat(101 * 1024),
                assets: [],
            });
            expect(
                validateImportedManifest(bigChangelog).some((e) => e.path === "changelog"),
            ).toBe(true);
        });
    });

    describe("Prometheus metrics registry & route normalization", () => {
        it("renders text exposition format and normalizes high-cardinality IDs", () => {
            expect(
                normalizeRoutePath(
                    "/api/v3/organizations/66666666-6666-4666-8666-666666666666/manifests/" +
                    "a".repeat(64) +
                    ".json",
                ),
            ).toBe("/api/v3/organizations/:id/manifests/:sha256.json");

            const metrics = getMetrics();
            metrics.httpRequestsTotal.inc({ surface: "public", method: "GET", status: "200" });
            const output = metrics.render();
            expect(output).toContain("# TYPE apiv3_http_requests_total counter");
            expect(output).toContain(
                "apiv3_http_requests_total{method=\"GET\",status=\"200\",surface=\"public\"}");
        });
    });

    describe("public cache L1 hit, stale-on-error fallback, and invalidation", () => {
        it(
            "caches fresh values, serves stale on transient DB errors, and invalidates by prefix",
            async () => {
                let calls = 0;
                const first = await getOrLoadCached({
                    kind: "announcements",
                    key: "pub:ann:proj1:0:all",
                    ttlSeconds: 1,
                    staleGraceSeconds: 60,
                    loader: async () => {
                        calls += 1;
                        return { count: calls };
                    },
                });
                expect(first).toEqual({ value: { count: 1 }, stale: false });

                // Immediate second call hits L1
                const second = await getOrLoadCached({
                    kind: "announcements",
                    key: "pub:ann:proj1:0:all",
                    ttlSeconds: 1,
                    staleGraceSeconds: 60,
                    loader: async () => {
                        calls += 1;
                        return { count: calls };
                    },
                });
                expect(second).toEqual({ value: { count: 1 }, stale: false });
                expect(calls).toBe(1);

                // Invalidate namespace prefix forces reload
                await invalidateProjectAnnouncementsCache("proj1");
                const third = await getOrLoadCached({
                    kind: "announcements",
                    key: "pub:ann:proj1:0:all",
                    ttlSeconds: 60,
                    staleGraceSeconds: 60,
                    loader: async () => {
                        calls += 1;
                        return { count: calls };
                    },
                });
                expect(third).toEqual({ value: { count: 2 }, stale: false });

                // Force stale-on-error by using ttlSeconds: 0 (immediately soft-expired)
                const seeded = await getOrLoadCached({
                    kind: "manifest",
                    key: "pub:manifest:stale-test",
                    ttlSeconds: 1,
                    staleGraceSeconds: 120,
                    loader: async () => (
                        { version: "1.0.0" }
                    ),
                });
                expect(seeded.stale).toBe(false);

                // Wait just over 1s so soft TTL expires while inside stale grace window
                await new Promise((resolve) => setTimeout(resolve, 1100));

                const transientErr = Object.assign(
                    new Error("connect ECONNREFUSED 127.0.0.1:5432"),
                    {
                        code: "ECONNREFUSED",
                    },
                );
                const fallback = await getOrLoadCached({
                    kind: "manifest",
                    key: "pub:manifest:stale-test",
                    ttlSeconds: 1,
                    staleGraceSeconds: 120,
                    loader: async () => {
                        throw transientErr;
                    },
                });
                expect(fallback).toEqual({ value: { version: "1.0.0" }, stale: true });

                // Non-transient error must NOT be swallowed into stale fallback
                await expect(
                    getOrLoadCached({
                        kind: "manifest",
                        key: "pub:manifest:stale-test",
                        ttlSeconds: 1,
                        staleGraceSeconds: 120,
                        loader: async () => {
                            throw ApiError.notFound("NOT_FOUND", "missing");
                        },
                    }),
                ).rejects.toThrow("missing");
            },
        );
    });

    describe("rate limiter & ApiError.tooManyRequests", () => {
        it("enforces fixed-window limits and exposes Retry-After header", async () => {
            const r1 = await consumeRateLimit({
                bucket: "test",
                key: "1.2.3.4",
                limit: 2,
                windowSeconds: 60,
            });
            const r2 = await consumeRateLimit({
                bucket: "test",
                key: "1.2.3.4",
                limit: 2,
                windowSeconds: 60,
            });
            const r3 = await consumeRateLimit({
                bucket: "test",
                key: "1.2.3.4",
                limit: 2,
                windowSeconds: 60,
            });
            expect(r1.allowed).toBe(true);
            expect(r2.allowed).toBe(true);
            expect(r3.allowed).toBe(false);
            expect(r3.retryAfterSeconds).toBeGreaterThanOrEqual(1);

            const err = ApiError.tooManyRequests("slow down", 12);
            expect(err.status).toBe(429);
            expect(err.headers?.["retry-after"]).toBe("12");
        });
    });

    describe("OpenAPI backward-compatibility diff", () => {
        it("allows additive endpoints/fields and flags breaking removals", () => {
            const base = {
                paths: {
                    "/v3/health": {
                        get: {
                            responses: {
                                "200": {
                                    content: {
                                        "application/json": {
                                            schema: {
                                                type: "object",
                                                required: ["ok"],
                                                properties: { ok: { type: "boolean" } },
                                            },
                                        },
                                    },
                                },
                            },
                        },
                    },
                },
            };

            const additive = {
                paths: {
                    ...base.paths,
                    "/v3/ready": {
                        get: { responses: { "200": {} } },
                    },
                },
            };
            expect(diffPublicOpenApi(base, additive)).toEqual([]);

            const breaking = {
                paths: {
                    "/v3/health": {
                        get: {
                            parameters: [{ in: "query", name: "strict", required: true }],
                            responses: {
                                "200": {
                                    content: {
                                        "application/json": {
                                            schema: {
                                                type: "object",
                                                required: [],
                                                properties: {},
                                            },
                                        },
                                    },
                                },
                            },
                        },
                    },
                },
            };
            const issues = diffPublicOpenApi(base, breaking);
            expect(issues.some((i) => i.includes("newly required parameter"))).toBe(true);
            expect(issues.some((i) => i.includes("required response field removed"))).toBe(true);
        });
    });
});
