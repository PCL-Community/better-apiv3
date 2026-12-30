import { onPublicCacheInvalidate } from "@/infrastructure/cache/public-cache";
import { getConfig } from "@/infrastructure/config";
import { etagMatchesHeader } from "@/infrastructure/http/cache";
import { getLogger } from "@/infrastructure/http/logger";
import { sanitizeRequestId } from "@/infrastructure/http/middleware";
import { consumePublicRateLimitFast, peerAddress } from "@/infrastructure/http/rate-limit";
import { getMetrics, normalizeRoutePath } from "@/infrastructure/metrics";
import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from "node:http";
import { gunzipSync, gzipSync } from "node:zlib";

import { productionSecurityHeaders } from "../../next.config";
import { getReadinessResponse } from "./readiness";

const MAX_EDGE_ENTRIES = 512;
const MAX_EDGE_BYTES = 32 * 1024 * 1024;
const MIN_GZIP_BYTES = 256;

const CONDITIONAL_304_NAMES = [
    "etag",
    "cache-control",
    "expires",
    "date",
    "location",
    "vary",
    "warning",
    "link",
    "content-digest",
    "x-apiv3-delegation",
    "content-language",
    "access-control-allow-origin",
    "access-control-expose-headers",
    "x-request-id",
    "x-content-type-options",
    "referrer-policy",
] as const;

const CORS_EXPOSE =
    "ETag,Content-Language,X-Request-Id,Content-Digest,X-ApiV3-Delegation,Link,Warning";

// Pre-build static security + CORS headers once at startup (zero per-request array iteration).
const BASE_PUBLIC_HEADERS: Record<string, string> = (() => {
    const h: Record<string, string> = {};
    for (const { key, value } of productionSecurityHeaders) {
        h[key.toLowerCase()] = value;
    }
    // Hono secureHeaders() sets referrer-policy: no-referrer on public API responses.
    h["referrer-policy"] = "no-referrer";
    h["x-content-type-options"] = "nosniff";
    h["access-control-allow-origin"] = "*";
    h["access-control-expose-headers"] = CORS_EXPOSE;
    return h;
})();

const HEALTH_BASE_HEADERS: Record<string, string> = {
    ...BASE_PUBLIC_HEADERS,
    "content-type": "application/json; charset=UTF-8",
    "cache-control": "no-store",
};

type EdgeEntry = {
    key: string;
    path: string;
    routeLabel: string;
    rawBody: Buffer | null;
    gzipBody: Buffer | null;
    strongEtag: string;
    weakEtag: string;
    headers: Record<string, string>;
    cacheControlTemplate: string;
    immutable: boolean;
    mustRevalidate: boolean;
    maxAgeSeconds: number;
    storedAtMs: number;
    cacheUntilMs: number;
    expiresAtMs: number;
    varyAcceptLanguage: boolean;
    sizeBytes: number;
};

const edgeCache = new Map<string, EdgeEntry>();
const varyLanguagePaths = new Set<string>();
let edgeTotalBytes = 0;

onPublicCacheInvalidate(() => {
    edgeCache.clear();
    edgeTotalBytes = 0;
});

function evictKey(key: string): void {
    const existing = edgeCache.get(key);
    if (existing) {
        edgeTotalBytes -= existing.sizeBytes;
        edgeCache.delete(key);
    }
}

function storeEdgeEntry(entry: EdgeEntry): void {
    if (entry.sizeBytes > 4 * 1024 * 1024) {
        return;
    }
    evictKey(entry.key);
    while (
        edgeCache.size >= MAX_EDGE_ENTRIES
        || (edgeTotalBytes + entry.sizeBytes > MAX_EDGE_BYTES && edgeCache.size > 0)
    ) {
        const oldest = edgeCache.keys().next().value;
        if (!oldest) {
            break;
        }
        evictKey(oldest);
    }
    edgeCache.set(entry.key, entry);
    edgeTotalBytes += entry.sizeBytes;
}

function acceptsGzip(header: string | string[] | undefined): boolean {
    if (!header) {
        return false;
    }
    const raw = Array.isArray(header) ? header.join(",") : header;
    return raw.includes("gzip");
}

function parseMaxAge(cacheControl: string): number {
    const match = /(?:^|,)\s*max-age=(\d+)/i.exec(cacheControl);
    return match ? Number(match[1]) : 0;
}

function inferRouteLabel(path: string): string {
    if (path === "/v3/health" || path === "/v3/ready" || path === "/v3/openapi.json") {
        return path;
    }
    if (path.endsWith("/head") && path.includes("/channels/")) {
        return "/v3/:org/:project/channels/:channel/head";
    }
    if (path.includes("/indexes/") && path.endsWith(".json")) {
        return "/v3/:org/:project/indexes/:file";
    }
    if (path.endsWith("/announcements")) {
        return "/v3/:org/:project/announcements";
    }
    if (path.includes("/delegations/") && path.endsWith(".json")) {
        return "/v3/:org/:project/delegations/:file";
    }
    return normalizeRoutePath(path);
}

function recordFastMetrics(
    method: string,
    route: string,
    status: number,
    startedAt: number,
    requestId: string,
    path: string,
    localeHeader?: string,
): void {
    const durationMs = performance.now() - startedAt;
    const metrics = getMetrics();
    metrics.httpRequestsTotal.inc({
        surface: "public",
        method,
        route,
        status: String(status),
    });
    metrics.httpRequestDurationSeconds.observe(durationMs / 1000, {
        surface: "public",
        method,
        route,
    });
    const logger = getLogger();
    if (logger.isLevelEnabled("info")) {
        logger.info(
            {
                requestId,
                method,
                path,
                status,
                durationMs: Math.round(durationMs),
                ...(localeHeader ? { locale: localeHeader } : {}),
            },
            "request",
        );
    }
}

function computeCacheControl(entry: EdgeEntry, now: number): string {
    if (entry.immutable || !entry.mustRevalidate) {
        return entry.cacheControlTemplate;
    }
    const elapsedSec = Math.floor((now - entry.storedAtMs) / 1000);
    const remaining = Math.max(0, entry.maxAgeSeconds - elapsedSec);
    return `public, max-age=${remaining}, must-revalidate`;
}

function getRawBody(entry: EdgeEntry): Buffer {
    if (entry.rawBody) {
        return entry.rawBody;
    }
    const raw = gunzipSync(entry.gzipBody!);
    entry.rawBody = raw;
    edgeTotalBytes += raw.length;
    entry.sizeBytes += raw.length;
    return raw;
}

function getGzipBody(entry: EdgeEntry): Buffer | null {
    if (entry.gzipBody) {
        return entry.gzipBody;
    }
    const raw = entry.rawBody;
    if (!raw || raw.length < MIN_GZIP_BYTES) {
        return null;
    }
    const gz = gzipSync(raw, { level: 4 });
    entry.gzipBody = gz;
    edgeTotalBytes += gz.length;
    entry.sizeBytes += gz.length;
    return gz;
}

function appendVaryEncoding(vary: string | undefined): string {
    if (!vary) {
        return "Accept-Encoding";
    }
    if (vary.toLowerCase().includes("accept-encoding")) {
        return vary;
    }
    return `${vary}, Accept-Encoding`;
}

function writeRateLimited(
    res: ServerResponse,
    requestId: string,
    limit: number,
    retryAfter: number,
    path: string,
): void {
    const body = JSON.stringify({
        type: "about:blank",
        title: "请求过于频繁，请稍后重试",
        status: 429,
        code: "RATE_LIMITED",
        detail: "请求过于频繁，请稍后重试",
        retryAfter,
        instance: path,
        requestId,
    });
    res.writeHead(429, {
        ...BASE_PUBLIC_HEADERS,
        "content-type": "application/problem+json",
        "cache-control": "no-store",
        "retry-after": String(retryAfter),
        "x-ratelimit-limit": String(limit),
        "x-ratelimit-remaining": "0",
        "x-request-id": requestId,
        "content-length": String(Buffer.byteLength(body)),
    });
    res.end(body);
}

function writeBusy(res: ServerResponse, requestId: string, path: string): void {
    const body = JSON.stringify({
        type: "about:blank",
        title: "服务繁忙，请稍后重试",
        status: 503,
        code: "CAPACITY_EXCEEDED",
        detail: "服务繁忙，请稍后重试",
        instance: path,
        requestId,
    });
    res.writeHead(503, {
        ...BASE_PUBLIC_HEADERS,
        "content-type": "application/problem+json",
        "cache-control": "no-store",
        "retry-after": "2",
        "x-request-id": requestId,
        "content-length": String(Buffer.byteLength(body)),
    });
    res.end(body);
}

let fastProbeActive = 0;

/**
 * Attempts to serve a public GET/HEAD request directly over raw `node:http`
 * without allocating Web Fetch Request/Response objects or invoking Hono.
 * Returns `true` if handled, or `false` to fall through to Hono.
 */
export async function tryServePublicFastPath(
    req: IncomingMessage,
    res: ServerResponse,
    rawUrl: string,
    path: string,
): Promise<boolean> {
    const method = req.method || "GET";
    const isHead = method === "HEAD";
    const startedAt = performance.now();

    // 1. Native fast-path for /v3/health (works in all environments, zero Web Fetch overhead)
    if (path === "/v3/health") {
        const requestId = sanitizeRequestId(req.headers["x-request-id"] as string | undefined);
        if (fastProbeActive >= 512) {
            getMetrics().admissionRejectedTotal.inc({ group: "probe", reason: "capacity" });
            writeBusy(res, requestId, path);
            recordFastMetrics(method, "/v3/health", 503, startedAt, requestId, path);
            return true;
        }
        fastProbeActive += 1;
        try {
            const payload = Buffer.from(
                `{"status":"ok","time":"${new Date().toISOString()}"}`,
            );
            res.writeHead(200, {
                ...HEALTH_BASE_HEADERS,
                "x-request-id": requestId,
                "content-length": String(payload.length),
            });
            res.end(isHead ? undefined : payload);
            recordFastMetrics(method, "/v3/health", 200, startedAt, requestId, path);
            return true;
        } finally {
            fastProbeActive -= 1;
        }
    }

    // 2. Native fast-path for /v3/ready (shared 250ms cached readiness snapshot)
    if (path === "/v3/ready") {
        const requestId = sanitizeRequestId(req.headers["x-request-id"] as string | undefined);
        const qIdx = rawUrl.indexOf("?");
        let scope: "read" | "deployment" = "read";
        if (qIdx >= 0) {
            const qs = rawUrl.slice(qIdx + 1);
            if (qs === "scope=deployment") {
                scope = "deployment";
            } else if (qs !== "" && qs !== "scope=read") {
                // Unknown or invalid query param: fall through to Hono Zod validation.
                return false;
            }
        }
        if (fastProbeActive >= 512) {
            getMetrics().admissionRejectedTotal.inc({ group: "probe", reason: "capacity" });
            writeBusy(res, requestId, path);
            recordFastMetrics(method, "/v3/ready", 503, startedAt, requestId, path);
            return true;
        }
        fastProbeActive += 1;
        try {
            const result = await getReadinessResponse(scope);
            res.writeHead(result.httpStatus, {
                ...HEALTH_BASE_HEADERS,
                "x-request-id": requestId,
                "content-length": String(result.body.length),
            });
            res.end(isHead ? undefined : result.body);
            recordFastMetrics(method, "/v3/ready", result.httpStatus, startedAt, requestId, path);
            return true;
        } finally {
            fastProbeActive -= 1;
        }
    }

    // 3. Pre-rendered + pre-compressed HTTP edge cache (production only)
    if (process.env.NODE_ENV !== "production") {
        return false;
    }

    const lang = varyLanguagePaths.has(path)
        ? String(req.headers["accept-language"] ?? "").slice(0, 64)
        : "";
    const cacheKey = lang ? `${rawUrl}\0${lang}` : rawUrl;
    const entry = edgeCache.get(cacheKey);
    if (!entry) {
        return false;
    }

    const now = Date.now();
    if (now >= entry.cacheUntilMs || now >= entry.expiresAtMs) {
        evictKey(cacheKey);
        return false;
    }

    const requestId = sanitizeRequestId(req.headers["x-request-id"] as string | undefined);
    const config = getConfig();
    let rlHeaders: Record<string, string> | null = null;
    if (config.rateLimit.enabled) {
        const ip = peerAddress(
            req.socket.remoteAddress,
            req.headers["x-forwarded-for"] as string | undefined,
        );
        const limit = config.rateLimit.public;
        const rl = consumePublicRateLimitFast({ bucket: "public", key: ip, limit });
        if (!rl.allowed) {
            getMetrics().rateLimitRejectionsTotal.inc({ bucket: "public" });
            writeRateLimited(res, requestId, limit, rl.retryAfterSeconds, path);
            recordFastMetrics(method, entry.routeLabel, 429, startedAt, requestId, path);
            return true;
        }
        rlHeaders = {
            "x-ratelimit-limit": String(limit),
            "x-ratelimit-remaining": String(rl.remaining),
        };
    }

    getMetrics().publicCacheRequestsTotal.inc({ kind: "http_edge", outcome: "hit_l1" });

    const wantGzip = acceptsGzip(req.headers["accept-encoding"]);
    const gzipPayload = wantGzip ? getGzipBody(entry) : null;
    const useGzip = gzipPayload !== null;
    const etag = useGzip ? entry.weakEtag : entry.strongEtag;
    const cacheControl = computeCacheControl(entry, now);
    const ifNoneMatch = req.headers["if-none-match"] as string | undefined;

    if (ifNoneMatch && etagMatchesHeader(ifNoneMatch, entry.strongEtag)) {
        const headers304: OutgoingHttpHeaders = {};
        for (const name of CONDITIONAL_304_NAMES) {
            const v = entry.headers[name];
            if (v !== undefined) {
                headers304[name] = v;
            }
        }
        headers304["cache-control"] = cacheControl;
        headers304.etag = etag;
        headers304.vary = appendVaryEncoding(entry.headers.vary);
        headers304["x-request-id"] = requestId;
        if (rlHeaders) {
            headers304["x-ratelimit-limit"] = rlHeaders["x-ratelimit-limit"];
            headers304["x-ratelimit-remaining"] = rlHeaders["x-ratelimit-remaining"];
        }
        res.writeHead(304, headers304);
        res.end();
        recordFastMetrics(
            method,
            entry.routeLabel,
            304,
            startedAt,
            requestId,
            path,
            entry.headers["content-language"],
        );
        return true;
    }

    const body = useGzip ? gzipPayload : getRawBody(entry);
    const headers200: OutgoingHttpHeaders = {
        ...entry.headers,
        "cache-control": cacheControl,
        etag,
        "x-request-id": requestId,
        "content-length": String(body.length),
    };
    if (useGzip) {
        headers200["content-encoding"] = "gzip";
        headers200.vary = appendVaryEncoding(entry.headers.vary);
    } else {
        delete headers200["content-encoding"];
    }
    if (rlHeaders) {
        headers200["x-ratelimit-limit"] = rlHeaders["x-ratelimit-limit"];
        headers200["x-ratelimit-remaining"] = rlHeaders["x-ratelimit-remaining"];
    }
    res.writeHead(200, headers200);
    res.end(isHead ? undefined : body);
    recordFastMetrics(
        method,
        entry.routeLabel,
        200,
        startedAt,
        requestId,
        path,
        entry.headers["content-language"],
    );
    return true;
}

/**
 * Wraps a `ServerResponse` on a production cache miss to capture eligible 200 OK
 * public responses into the pre-compressed edge cache without altering response bytes.
 */
export function attachEdgeCacheCapture(
    req: IncomingMessage,
    res: ServerResponse,
    rawUrl: string,
    path: string,
): void {
    if (process.env.NODE_ENV !== "production" || req.method !== "GET") {
        return;
    }
    if (path === "/v3/health" || path === "/v3/ready") {
        return;
    }
    if (req.headers["if-none-match"]) {
        // Don't capture 304 responses; wait for a full 200 response.
        return;
    }

    const chunks: Buffer[] = [];
    let totalCaptured = 0;
    let eligible = true;
    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);

    const recordChunk = (chunk: unknown, encoding?: BufferEncoding) => {
        if (!eligible || chunk == null) {
            return;
        }
        const buf = Buffer.isBuffer(chunk)
            ? chunk
            : typeof chunk === "string"
              ? Buffer.from(chunk, encoding)
              : Buffer.from(chunk as Uint8Array);
        totalCaptured += buf.length;
        if (totalCaptured > 4 * 1024 * 1024) {
            eligible = false;
            chunks.length = 0;
            return;
        }
        chunks.push(buf);
    };

    res.write = ((chunk: unknown, encodingOrCb?: unknown, cb?: unknown) => {
        const enc = typeof encodingOrCb === "string" ? (encodingOrCb as BufferEncoding) : undefined;
        recordChunk(chunk, enc);
        return origWrite(
            chunk as Parameters<ServerResponse["write"]>[0],
            encodingOrCb as Parameters<ServerResponse["write"]>[1],
            cb as Parameters<ServerResponse["write"]>[2],
        );
    }) as ServerResponse["write"];

    res.end = ((chunk?: unknown, encodingOrCb?: unknown, cb?: unknown) => {
        if (typeof chunk !== "function") {
            const enc =
                typeof encodingOrCb === "string" ? (encodingOrCb as BufferEncoding) : undefined;
            recordChunk(chunk, enc);
        }
        const result = origEnd(
            chunk as Parameters<ServerResponse["end"]>[0],
            encodingOrCb as Parameters<ServerResponse["end"]>[1],
            cb as Parameters<ServerResponse["end"]>[2],
        );

        if (eligible && res.statusCode === 200 && chunks.length > 0) {
            const cc = String(res.getHeader("cache-control") ?? "");
            const etagHeader = String(res.getHeader("etag") ?? "");
            if (
                etagHeader
                && cc.includes("public")
                && !cc.includes("no-store")
                && !cc.includes("private")
            ) {
                const maxAge = parseMaxAge(cc);
                const immutable = cc.includes("immutable");
                if (immutable || maxAge > 0) {
                    const bodyBuf = chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks);
                    const contentEncoding = String(res.getHeader("content-encoding") ?? "").toLowerCase();
                    if (contentEncoding === "" || contentEncoding === "gzip") {
                        const isGzip = contentEncoding === "gzip";
                        const strongEtag = etagHeader.replace(/^W\//i, "");
                        const weakEtag = `W/${strongEtag}`;
                        const rawHeaders = res.getHeaders();
                        const headers: Record<string, string> = {};
                        for (const [k, v] of Object.entries(rawHeaders)) {
                            if (v === undefined) {
                                continue;
                            }
                            const lower = k.toLowerCase();
                            if (
                                lower === "content-length"
                                || lower === "transfer-encoding"
                                || lower === "x-request-id"
                                || lower === "x-ratelimit-limit"
                                || lower === "x-ratelimit-remaining"
                                || lower === "date"
                                || lower === "connection"
                                || lower === "keep-alive"
                            ) {
                                continue;
                            }
                            headers[lower] = Array.isArray(v) ? v.join(", ") : String(v);
                        }
                        const vary = (headers.vary ?? "").toLowerCase();
                        const varyLang = vary.includes("accept-language");
                        if (varyLang) {
                            varyLanguagePaths.add(path);
                        }
                        const lang = varyLang
                            ? String(req.headers["accept-language"] ?? "").slice(0, 64)
                            : "";
                        const key = lang ? `${rawUrl}\0${lang}` : rawUrl;
                        const now = Date.now();
                        const edgeTtlMs = immutable
                            ? 300_000
                            : path.endsWith("/head")
                              ? Math.min(1_500, maxAge * 1000)
                              : Math.min(2_000, maxAge * 1000);
                        storeEdgeEntry({
                            key,
                            path,
                            routeLabel: inferRouteLabel(path),
                            rawBody: isGzip ? null : bodyBuf,
                            gzipBody: isGzip ? bodyBuf : null,
                            strongEtag,
                            weakEtag,
                            headers,
                            cacheControlTemplate: cc,
                            immutable,
                            mustRevalidate: cc.includes("must-revalidate"),
                            maxAgeSeconds: maxAge,
                            storedAtMs: now,
                            cacheUntilMs: now + edgeTtlMs,
                            expiresAtMs: now + (immutable ? 300_000 : maxAge * 1000),
                            varyAcceptLanguage: varyLang,
                            sizeBytes: bodyBuf.length,
                        });
                    }
                }
            }
        }
        return result;
    }) as ServerResponse["end"];
}
