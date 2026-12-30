import { getConfig, initializeConfig } from "@/infrastructure/config";
import { getLogger } from "@/infrastructure/http/logger";
import { cleanupStaleUploads } from "@/infrastructure/storage/upload-capacity";
import { closeDatabase, enableWebDatabaseIsolation } from "@/infrastructure/db";
import { closeRedis } from "@/infrastructure/redis";
import next from "next";
import { createServer } from "node:http";

import { createWebHandler } from "./web-handler";

initializeConfig("web");
const hostname = process.env.HOSTNAME || "0.0.0.0";
const port = Number(process.env.PORT || 3000);
const app = next({ dev: false, hostname, port });
enableWebDatabaseIsolation();
await app.prepare();
await cleanupStaleUploads();
const cleanup = setInterval(
    () =>
        void cleanupStaleUploads().catch((err) =>
            getLogger().warn({ err }, "upload cleanup failed"),
        ),
    300000,
);
cleanup.unref();

const server = createServer(
    {
        headersTimeout: 15000,
        requestTimeout: Math.max(60000, getConfig().upload.timeout * 1000),
        maxHeaderSize: 32768,
        keepAliveTimeout: 5000,
    },
    createWebHandler(app.getRequestHandler()),
);
server.maxConnections = Math.max(
    2048,
    getConfig().concurrency.public * 2
        + getConfig().events.maxConnections
        + getConfig().concurrency.admin,
);
server.listen(port, hostname);

function shutdown() {
    setTimeout(() => process.exit(1), 10_000).unref();
    clearInterval(cleanup);
    server.close(async () => {
        await app.close();
        await Promise.all([closeDatabase(), closeRedis()]);
    });
}

process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
