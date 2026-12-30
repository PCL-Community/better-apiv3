import { boundedJson } from "@/infrastructure/http/admin-guards";
import { problemResponse } from "@/infrastructure/http/errors";
import { type AppEnv, originGuard, requestContext } from "@/infrastructure/http/middleware";
import { rateLimitMiddleware, resetLocalRateLimits } from "@/infrastructure/http/rate-limit";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/infrastructure/config", () => ({
    getEnv: () => ({
        NODE_ENV: "test",
        APP_ORIGIN: "https://admin.example",
    }),
    getConfig: () => ({
        security: { trustedProxies: ["192.0.2.90"] },
        rateLimit: { enabled: true },
        logging: { level: "info" },
    }),
    isProduction: () => false,
}));

function createApp() {
    const app = new Hono<AppEnv>();
    app.use(requestContext());
    app.onError((error, c) => problemResponse(c, error));
    return app;
}

describe("HTTP request guards", () => {
    afterEach(() => {
        vi.useRealTimers();
        resetLocalRateLimits();
    });

    it("accepts empty DELETE streams and requires JSON when a body is provided", async () => {
        const app = createApp();
        app.use(boundedJson);
        app.delete("/", (c) => c.body(null, 204));
        const empty = new Uint8Array(0);
        expect((await app.request("/", { method: "DELETE", body: empty })).status).toBe(204);
        expect((await app.request("/", { method: "DELETE", body: "text" })).status).toBe(415);
    });

    it("only accepts same-origin fetch metadata in place of an absent Origin", async () => {
        const app = createApp();
        app.use(originGuard());
        app.post("/", (c) => c.body(null, 204));
        const write = (headers: HeadersInit) => app.request("/", { method: "POST", headers });

        expect((await write({ Origin: "https://admin.example" })).status).toBe(204);
        expect((await write({ "Sec-Fetch-Site": "same-origin" })).status).toBe(204);
        expect((await write({})).status).toBe(403);
        expect((await write({ "Sec-Fetch-Site": "same-site" })).status).toBe(403);

        const rejected = await write({
            Origin: "https://other.example",
            "Sec-Fetch-Site": "same-origin",
        });
        expect(rejected.status).toBe(403);
        expect(await rejected.json()).toMatchObject({ code: "CSRF_ORIGIN_REJECTED" });
    });

    it("limits direct connections by peer address when there is no proxy", async () => {
        const app = createApp();
        app.use(rateLimitMiddleware({ bucket: "public", limit: () => 1 }));
        app.get("/", (c) => c.text("ok"));
        const read = (remoteAddress: string) => app.request("/", {}, { remoteAddress });

        expect((await read("192.0.2.1")).status).toBe(200);
        expect((await read("192.0.2.2")).status).toBe(200);
        expect((await read("192.0.2.1")).status).toBe(429);
    });

    it("isolates proxy clients and restores their quota at the next window", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date("2026-01-01T12:00:59.900Z"));
        const app = createApp();
        app.use(rateLimitMiddleware({ bucket: "public", limit: () => 1 }));
        app.get("/", (c) => c.text("ok"));
        const read = (chain: string) =>
            app.request(
                "/",
                { headers: { "X-Forwarded-For": chain } },
                { remoteAddress: "192.0.2.90" },
            );

        expect((await read("192.0.2.1, 198.51.100.1")).status).toBe(200);
        const exhausted = await read("192.0.2.2, 198.51.100.1");
        expect(exhausted.status).toBe(429);
        expect(exhausted.headers.get("retry-after")).toBe("1");
        expect(exhausted.headers.get("cache-control")).toBe("no-store");
        expect(await exhausted.json()).toMatchObject({ code: "RATE_LIMITED", retryAfter: 1 });
        expect((await read("192.0.2.1, 198.51.100.2")).status).toBe(200);

        vi.setSystemTime(new Date("2026-01-01T12:01:00.000Z"));
        expect((await read("198.51.100.1")).status).toBe(200);
    });

    it("keeps the request ID but excludes query parameters and internal errors from 500s", async () => {
        const app = createApp();
        app.get("/status", () => {
            throw new Error("private upstream detail");
        });
        const response = await app.request("/status?token=private-query", {
            headers: { "X-Request-Id": "request-33" },
        });
        expect(response.status).toBe(500);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(response.headers.get("x-request-id")).toBe("request-33");
        const body = await response.text();
        expect(body).not.toContain("private-query");
        expect(body).not.toContain("private upstream detail");
        expect(JSON.parse(body)).toMatchObject({
            code: "INTERNAL_ERROR",
            instance: "/status",
            requestId: "request-33",
        });
    });
});
