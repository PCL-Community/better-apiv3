import { closeDatabase, getDb } from "@/infrastructure/db";
import { lobbyServices } from "@/infrastructure/db/schema";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import Redis from "ioredis";
import next from "next";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { requireDemo } from "./guard";
import { seed } from "./seed";

async function serveAssets() {
    const assets: Record<string, { content: string; contentType: string }> = JSON.parse(
        await readFile("/demo/assets.json", "utf8"),
    );
    const prefix = `/${process.env.S3_BUCKET}/`;
    createServer((req, res) => {
        const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
        if (req.method === "HEAD" && (
            path === prefix || `${path}/` === prefix
        )) {
            res.writeHead(200).end();
            return;
        }
        if (!path.startsWith(prefix) || (
            req.method !== "GET" && req.method !== "HEAD"
        )) {
            res.writeHead(403).end();
            return;
        }
        const entry = assets[path.slice(prefix.length)];
        if (!entry?.content) {
            res.writeHead(404).end();
            return;
        }
        res.writeHead(200, {
            "Content-Type": entry.contentType,
            "Content-Length": Buffer.byteLength(entry.content),
        }).end(entry.content);
    }).listen(8333, "127.0.0.1");
}

async function simulateServices(redis: Redis) {
    const services = await getDb()
        .select({
            id: lobbyServices.id,
            slug: lobbyServices.slug,
            seconds: lobbyServices.staleAfterSeconds,
        })
        .from(lobbyServices);
    await Promise.all(
        services.map(({ id, slug, seconds }) => {
            const delayed = slug === "search";
            const heartbeat = {
                status: delayed
                    ? "degraded"
                    : "operational",
                reason: delayed
                    ? "索引更新中，部分搜索结果可能延迟。"
                    : null,
                observedAt: new Date().toISOString(),
                validUntil: new Date(Date.now() + seconds * 1000).toISOString(),
            };
            return redis.set(
                `lobby:heartbeat:${id}`,
                JSON.stringify(heartbeat),
                "EX",
                seconds + 30,
            );
        }),
    );
}

async function main() {
    const { port, origin, host } = requireDemo();
    await migrate(getDb(), { migrationsFolder: "./drizzle" });
    await seed();
    await serveAssets();
    const redis = new Redis(process.env.REDIS_URL!);
    await simulateServices(redis);
    setInterval(() => simulateServices(redis).catch(console.error), 30000);

    const app = next({ dev: false, hostname: "127.0.0.1", port });
    await app.prepare();
    const handle = app.getRequestHandler();
    const server = createServer((req, res) => {
        if (req.headers.host !== host || (
            req.headers.origin && req.headers.origin !== origin
        )) {
            res.writeHead(403).end();
            return;
        }
        const pathname = new URL(req.url ?? "/", origin).pathname;
        if (
            pathname.startsWith("/api/auth/") &&
            !["/api/auth/sign-out", "/api/auth/get-session"].includes(pathname)
        ) {
            res.writeHead(403).end();
            return;
        }
        if (pathname.startsWith("/preview-offline/")) {
            res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" }).end(
                pathname.startsWith("/preview-offline/download/")
                    ? "演示环境只展示安装包信息，未提供实际文件。请返回原页面继续浏览。"
                    : "这是本机离线演示，已停用外部跳转。请返回原页面继续浏览。",
            );
            return;
        }
        req.headers["x-local-source"] = pathname.endsWith("/source")
            ? "1"
            : "0";
        void handle(req, res);
    });
    server.listen("/bridge/demo.sock");
    process.once("SIGTERM", async () => {
        server.close();
        redis.disconnect();
        await closeDatabase();
        process.exit(0);
    });
}

main().catch((error) => {
    console.error(error instanceof Error
        ? error.message
        : "Demo startup failed");
    process.exit(1);
});
