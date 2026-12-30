import { getConfig, initializeConfig } from "@/infrastructure/config";
import { getLogger } from "@/infrastructure/http/logger";
import { cleanupStaleUploads } from "@/infrastructure/storage/upload-capacity";
import { closeDatabase, enableWebDatabaseIsolation } from "@/infrastructure/db";
import { closeRedis } from "@/infrastructure/redis";
import next from "next";
import cluster from "node:cluster";
import { createServer } from "node:http";
import { availableParallelism } from "node:os";

import { createWebHandler } from "./web-handler";

function resolveWorkerCount(): number {
    const raw = process.env.WEB_WORKERS?.trim();
    if (!raw || raw === "1") {
        return 1;
    }
    if (raw === "auto") {
        return Math.max(1, Math.min(8, availableParallelism()));
    }
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed) || parsed < 1) {
        return 1;
    }
    return Math.min(parsed, availableParallelism());
}

const workers = resolveWorkerCount();

if (workers > 1 && cluster.isPrimary) {
    initializeConfig("web");
    await cleanupStaleUploads();
    const cleanup = setInterval(
        () =>
            void cleanupStaleUploads().catch((err) =>
                getLogger().warn({ err }, "upload cleanup failed"),
            ),
        300000,
    );
    cleanup.unref();

    let shuttingDown = false;
    for (let i = 0; i < workers; i += 1) {
        cluster.fork();
    }
    cluster.on("exit", (worker, code, signal) => {
        if (!shuttingDown) {
            getLogger().error({ pid: worker.process.pid, code, signal }, "web worker exited; restarting");
            cluster.fork();
        }
    });

    const shutdownPrimary = () => {
        shuttingDown = true;
        clearInterval(cleanup);
        for (const w of Object.values(cluster.workers ?? {})) {
            w?.kill("SIGTERM");
        }
        setTimeout(() => process.exit(0), 10_000).unref();
    };
    process.once("SIGTERM", shutdownPrimary);
    process.once("SIGINT", shutdownPrimary);
} else {
    initializeConfig("web");
    const hostname = process.env.HOSTNAME || "0.0.0.0";
    const port = Number(process.env.PORT || 3000);
    const app = next({ dev: false, hostname, port });
    enableWebDatabaseIsolation();
    await app.prepare();

    let cleanup: NodeJS.Timeout | undefined;
    if (workers === 1) {
        await cleanupStaleUploads();
        cleanup = setInterval(
            () =>
                void cleanupStaleUploads().catch((err) =>
                    getLogger().warn({ err }, "upload cleanup failed"),
                ),
            300000,
        );
        cleanup.unref();
    }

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
        if (cleanup) {
            clearInterval(cleanup);
        }
        server.close(async () => {
            await app.close();
            await Promise.all([closeDatabase(), closeRedis()]);
        });
    }

    process.once("SIGTERM", shutdown);
    process.once("SIGINT", shutdown);
}
