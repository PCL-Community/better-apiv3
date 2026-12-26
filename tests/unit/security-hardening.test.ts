import {
    clearPublicL1Cache,
    getNamespaceVersion,
    getOrLoadCached,
    invalidateProjectAnnouncementsCache,
    isTransientInfraError,
} from "@/infrastructure/cache/public-cache";
import {
    decryptSecret,
    encryptSecret,
    redactEndpointUrl,
    resolveMirrorCredentials,
    splitMirrorEndpoint,
} from "@/infrastructure/crypto/secrets";
import { cacheMaxAgeUntil } from "@/infrastructure/http/cache";
import { ApiError } from "@/infrastructure/http/errors";
import { consumeRateLimit, resetLocalRateLimits } from "@/infrastructure/http/rate-limit";
import { getMetrics, normalizeRoutePath } from "@/infrastructure/metrics";
import { DrizzleQueryError } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { diffPublicOpenApi } from "../../scripts/check-openapi-compat";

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

            // Never falls back to plaintext credentials embedded in the endpoint URL.
            expect(
                resolveMirrorCredentials({
                    endpoint: "sftp://legacy:plaintext@mirror.example.com:2222/releases",
                    credentialsEncrypted: null,
                }),
            ).toEqual({ username: "", password: "" });

            expect(redactEndpointUrl("ftps://user:secret@ftp.example.com")).toBe(
                "ftps://ftp.example.com",
            );
            expect(redactEndpointUrl(null)).toBeNull();
        });
    });

    describe("announcement dynamic cache max-age", () => {
        it("clamps max-age to the next visibility boundary", () => {
            const now = new Date("2026-01-01T00:00:00.000Z");
            expect(cacheMaxAgeUntil(null, now, 60)).toBe(60);
            expect(
                cacheMaxAgeUntil(new Date("2026-01-01T00:05:00.000Z"), now, 60),
            ).toBe(60);
            expect(
                cacheMaxAgeUntil(new Date("2026-01-01T00:00:17.000Z"), now, 60),
            ).toBe(17);
            expect(
                cacheMaxAgeUntil(new Date("2025-12-31T23:59:59.000Z"), now, 60),
            ).toBe(0);
            expect(
                cacheMaxAgeUntil(new Date("2026-01-01T00:00:00.900Z"), now, 60),
            ).toBe(0);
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
        it("distinguishes a wrapped connection reset from failed queries and API errors", () => {
            const reset = Object.assign(new Error("database disconnected"), { code: "ECONNRESET" });
            expect(isTransientInfraError(new DrizzleQueryError("select 1", [], reset))).toBe(true);
            expect(isTransientInfraError(new DrizzleQueryError(
                "select 1",
                [],
                new Error("bad query"),
            )))
                .toBe(false);
            expect(isTransientInfraError(ApiError.notFound("NOT_FOUND", "timeout exceeded")))
                .toBe(false);
        });

        it(
            "keeps a late public read from refilling the current cache after an admin edit",
            async () => {
                vi.resetModules();
                const admin = await import("@/infrastructure/cache/public-cache");
                const read = async (content: string) => {
                    const version = await getNamespaceVersion("pub:ns:ann:dual");
                    return getOrLoadCached({
                        kind: "announcements_list",
                        key: `pub:ann:dual:${version}:list`,
                        ttlSeconds: 60,
                        loader: async () => content,
                    });
                };

                const pending = read("old");
                await admin.invalidateProjectAnnouncementsCache("dual");
                expect((
                    await pending
                ).value).toBe("old");
                expect((
                    await read("new")
                ).value).toBe("new");
            },
        );

        it("shares concurrent loads per key and retries after a failed load", async () => {
            const loader = vi.fn()
                .mockRejectedValueOnce(new Error("unavailable"))
                .mockResolvedValue("recovered");
            const read = () => getOrLoadCached({
                kind: "announcements_list",
                key: "pub:ann:proj1:v1:list",
                ttlSeconds: 60,
                loader,
            });

            const attempts = await Promise.allSettled(Array.from({ length: 50 }, read));
            expect(attempts.every((result) => result.status === "rejected")).toBe(true);
            expect(loader).toHaveBeenCalledTimes(1);
            expect(await read()).toEqual({ value: "recovered", stale: false });
            expect(loader).toHaveBeenCalledTimes(2);
        });

        it("bypasses cached deployments when their namespace cannot be checked", async () => {
            const loader = vi.fn().mockResolvedValueOnce("active").mockResolvedValueOnce("paused");
            const input = {
                kind: "manifest_pointer",
                key: "pub:manifest:unavailable",
                ttlSeconds: 60,
                loader,
            };
            expect((
                await getOrLoadCached(input)
            ).value).toBe("active");
            const read = () => getOrLoadCached({ ...input, cacheable: false });
            expect((
                await read()
            ).value).toBe("paused");
            loader.mockRejectedValue(Object.assign(
                new Error("disconnected"),
                { code: "ECONNRESET" },
            ));
            await expect(read()).rejects.toThrow("disconnected");
        });

        it("caches a valid retry and rejects two consecutive expired loads", async () => {
            const loader = vi.fn()
                .mockResolvedValueOnce(1)
                .mockResolvedValueOnce(2)
                .mockResolvedValueOnce(3)
                .mockResolvedValueOnce(4);
            const read = () => getOrLoadCached({
                kind: "announcements_list",
                key: "pub:ann:proj1:v1:list",
                ttlSeconds: 60,
                isUsable: (version: number) => version >= 4,
                loader,
            });
            await expect(read()).rejects.toMatchObject({ status: 503 });
            expect(await read()).toEqual({ value: 4, stale: false });
            expect(await read()).toEqual({ value: 4, stale: false });
            expect(loader).toHaveBeenCalledTimes(4);
        });

        it("never falls back to an announcement past its visibility deadline", async () => {
            const entry = {
                kind: "announcements_detail",
                key: "pub:ann:proj1:v1:detail",
                ttlSeconds: 60,
                staleGraceSeconds: 120,
                isUsable: (value: { endsAt: number }) => value.endsAt > Date.now(),
            };
            const endsAt = Date.now() + 20_000;
            await getOrLoadCached({
                ...entry,
                loader: async () => (
                    { endsAt }
                ),
            });
            vi.useFakeTimers({ toFake: ["Date"] });
            try {
                vi.setSystemTime(endsAt);
                const unavailable = Object.assign(new Error("unavailable"), { code: "ETIMEDOUT" });
                await expect(getOrLoadCached({
                    ...entry,
                    loader: async () => {
                        throw unavailable;
                    },
                })).rejects.toBe(unavailable);
            } finally {
                vi.useRealTimers();
            }
        });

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
