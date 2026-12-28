import { getLogger } from "@/infrastructure/http/logger";
import { getRequestListener } from "@hono/node-server";
import type { IncomingMessage, RequestListener, ServerResponse } from "node:http";

import { productionSecurityHeaders } from "../../next.config";
import { createPublicApp } from "./public-app";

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
        try {
            if (isPublicRead(req)) {
                for (const { key, value } of productionSecurityHeaders) {
                    res.setHeader(key, value);
                }
                await servePublic(req, res);
            } else {
                await next(req, res);
            }
        } catch (error) {
            getLogger().error({ err: error }, "HTTP request failed");
            if (res.headersSent) {
                res.destroy();
            } else {
                res.writeHead(500).end();
            }
        }
    };
}
