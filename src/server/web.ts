import { closeDatabase } from "@/infrastructure/db";
import { closeRedis } from "@/infrastructure/redis";
import next from "next";
import { createServer } from "node:http";

import { createWebHandler } from "./web-handler";

const hostname = process.env.HOSTNAME || "0.0.0.0";
const port = Number(process.env.PORT || 3000);
const app = next({ dev: false, hostname, port });
await app.prepare();

const server = createServer(createWebHandler(app.getRequestHandler()));
server.listen(port, hostname);

function shutdown() {
    setTimeout(() => process.exit(1), 10_000).unref();
    server.close(async () => {
        await app.close();
        await Promise.all([closeDatabase(), closeRedis()]);
    });
}

process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
