import { getPoolStats } from "@/infrastructure/db";
import { getEnv } from "@/infrastructure/config";
import { getMetrics } from "@/infrastructure/metrics";
import { timingSafeEqual } from "node:crypto";

export const dynamic = "force-dynamic";

function isAuthorized(authHeader: string | null, expectedToken: string): boolean {
    if (!authHeader?.startsWith("Bearer ")) {
        return false;
    }
    const provided = Buffer.from(authHeader.slice("Bearer ".length), "utf8");
    const expected = Buffer.from(expectedToken, "utf8");
    if (provided.length !== expected.length) {
        return false;
    }
    return timingSafeEqual(provided, expected);
}

export async function GET(request: Request) {
    const token = getEnv().INTERNAL_METRICS_TOKEN;
    if (!token) {
        return new Response("Not Found", {
            status: 404,
            headers: { "cache-control": "no-store" },
        });
    }
    if (!isAuthorized(request.headers.get("authorization"), token)) {
        return new Response("Unauthorized", {
            status: 401,
            headers: {
                "cache-control": "no-store",
                "www-authenticate": 'Bearer realm="metrics"',
            },
        });
    }

    const metrics = getMetrics();
    const pool = getPoolStats();
    metrics.dbPoolConnections.set(pool.total, { state: "total" });
    metrics.dbPoolConnections.set(pool.idle, { state: "idle" });
    metrics.dbPoolConnections.set(pool.waiting, { state: "waiting" });

    return new Response(metrics.render(), {
        status: 200,
        headers: {
            "content-type": "text/plain; version=0.0.4; charset=utf-8",
            "cache-control": "no-store",
        },
    });
}
