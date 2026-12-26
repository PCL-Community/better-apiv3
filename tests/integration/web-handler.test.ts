import { createWebHandler } from "@/server/web-handler";
import { once } from "node:events";
import { createServer } from "node:http";
import { text } from "node:stream/consumers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

describe("production HTTP routing", () => {
    const server = createServer(createWebHandler(async (req, res) => {
        res.end(JSON.stringify({ method: req.method, url: req.url, body: await text(req) }));
    }));
    let origin: string;

    beforeAll(async () => {
        server.listen(0, "127.0.0.1");
        await once(server, "listening");
        const address = server.address();
        if (!address || typeof address === "string") {
            throw new Error("Missing HTTP address");
        }
        origin = `http://127.0.0.1:${address.port}`;
    });

    afterAll(() => server[Symbol.asyncDispose]());

    it("preserves public headers and serves HEAD without a body", async () => {
        const url = `${origin}/v3/health?probe=1`;
        const response = await fetch(url, {
            headers: { "x-request-id": "probe-1", origin: "https://client.example" },
        });
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ status: "ok" });
        expect(response.headers.get("x-request-id")).toBe("probe-1");
        expect(response.headers.get("access-control-allow-origin")).toBe("*");
        expect(response.headers.get("x-content-type-options")).toBe("nosniff");
        expect(response.headers.get("x-frame-options")).toBe("DENY");
        expect(response.headers.get("strict-transport-security")).toContain("max-age=31536000");
        expect(response.headers.get("cache-control")).toBe("no-store");

        const head = await fetch(url, { method: "HEAD" });
        expect(head.status).toBe(200);
        expect(head.headers.get("cache-control")).toBe("no-store");
        expect(await head.text()).toBe("");
    });

    it.each(["identity", "gzip"])("keeps the %s OpenAPI ETag on 304", async (encoding) => {
        const url = `${origin}/v3/openapi.json`;
        const headers = { "accept-encoding": encoding };
        const response = await fetch(url, { headers });
        expect(response.headers.get("content-encoding")).toBe(encoding === "gzip"
            ? "gzip"
            : null);
        expect(await response.json()).toMatchObject({ openapi: "3.1.0" });
        const etag = response.headers.get("etag");
        expect(etag).toBeTruthy();
        const cached = await fetch(url, { headers: { ...headers, "if-none-match": etag! } });
        expect(cached.status).toBe(304);
        expect(cached.headers.get("vary")).toContain("Accept-Encoding");
        expect(cached.headers.get("etag")).toBe(etag);
        expect(await cached.text()).toBe("");
    });

    it.each([
        ["GET", "/v3/health/"],
        ["GET", "/v3//health"],
        ["GET", "/api/v3/openapi.json"],
        ["GET", "/v30/health"],
        ["OPTIONS", "/v3/health"],
        ["POST", "/v3/org/project/lobby/services/auth/heartbeat?source=test"],
    ])("passes %s %s unchanged to Next", async (method, url) => {
        const body = method === "POST"
            ? JSON.stringify({ status: "operational" })
            : undefined;
        const response = await fetch(origin + url, { method, body, redirect: "manual" });
        expect(await response.json()).toEqual({ method, url, body: body ?? "" });
    });
});
