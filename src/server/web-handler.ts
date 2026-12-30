import { limited, requestScope, rejectedResponse } from "@/infrastructure/http/admission";
import { ApiError } from "@/infrastructure/http/errors";
import { peerAddress } from "@/infrastructure/http/rate-limit";
import { getLogger } from "@/infrastructure/http/logger";
import { getRequestListener } from "@hono/node-server";
import type { IncomingMessage, RequestListener, ServerResponse } from "node:http";

import { productionSecurityHeaders } from "../../next.config";
import { createPublicApp } from "./public-app";
import { attachEdgeCacheCapture, tryServePublicFastPath } from "./public-fast-path";

function isPublicRead(req: IncomingMessage): boolean {
    if (req.method !== "GET" && req.method !== "HEAD") {
        return false;
    }
    const path = req.url?.split("?", 1)[0];
    return (
        !!path
        && path.startsWith("/v3/")
        && !path.endsWith("/")
        && !path.includes("//")
        && !path.includes("\\")
    );
}

export function createWebHandler(
    next: (req: IncomingMessage, res: ServerResponse) => Promise<void>,
): RequestListener {
    const app = createPublicApp({ compress: true });
    const servePublic = getRequestListener(
        (request, { incoming }) =>
            app.fetch(request, {
                remoteAddress: incoming.socket.remoteAddress,
            }),
        { overrideGlobalObjects: false },
    );

    return async (req, res) => {
        const rawUrl = req.url ?? "/";
        const qIdx = rawUrl.indexOf("?");
        const path = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl;
        const publicRead = isPublicRead(req);
        if (!publicRead) {
            const large =
                req.method === "PUT" && /^\/api\/v3\/automation\/plans\/[^/]+\/files$/.test(path);
            if (!large && !req.complete) {
                const timer = setTimeout(() => {
                    if (!req.complete) {
                        req.destroy();
                    }
                }, 30000);
                timer.unref();
                const stop = () => clearTimeout(timer);
                req.once("end", stop);
                req.once("close", stop);
            }
        }
        try {
            if (publicRead) {
                if (await tryServePublicFastPath(req, res, rawUrl, path)) {
                    return;
                }
                for (const { key, value } of productionSecurityHeaders) {
                    res.setHeader(key, value);
                }
                attachEdgeCacheCapture(req, res, rawUrl, path);
                await servePublic(req, res);
            } else {
                const address = peerAddress(
                    req.socket.remoteAddress,
                    req.headers["x-forwarded-for"]?.toString(),
                );
                req.headers["x-apiv3-client-ip"] = address;
                const controller = new AbortController();
                res.once("close", () => {
                    if (!res.writableFinished) {
                        controller.abort();
                    }
                });
                const handle = () => next(req, res);
                await requestScope.run({ address, signal: controller.signal }, () =>
                    path === "/login" || path === "/admin" || path.startsWith("/admin/")
                        ? limited(
                              [
                                  { group: "page", max: 32 },
                                  { group: "page", key: address, max: 16, observe: true },
                              ],
                              handle,
                          )
                        : handle(),
                );
            }
        } catch (error) {
            if (error instanceof ApiError && !res.headersSent) {
                const response = rejectedResponse(error);
                res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
                res.end(await response.text());
                return;
            }
            getLogger().error({ err: error }, "HTTP request failed");
            if (res.headersSent) {
                res.destroy();
            } else {
                res.writeHead(500).end();
            }
        }
    };
}
