import {setTimeout as delay} from "node:timers/promises";

const [endpoint, interval, probe] = process.argv.slice(2);
const token = process.env.LOBBY_HEARTBEAT_TOKEN?.trim();
const report = new URL(endpoint);
const local = new URL(probe);
const loopback = (url) => ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
const period = Number(interval) * 1000;
if (!token || !/^lobby_[\w-]+$/.test(token)
    || !(
        period >= 5000 && period <= 1_800_000
    )
    || !loopback(local) || !["http:", "https:"].includes(local.protocol)
    || (
        report.protocol !== "https:" && !(
        loopback(report) && report.protocol === "http:"
        )
    )
    || !report.pathname.endsWith("/heartbeat") || report.search || report.hash
    || report.username || report.password || local.username || local.password) {
    throw new Error("Check LOBBY_HEARTBEAT_TOKEN, heartbeat URL, interval and local health URL");
}

do {
    const started = Date.now();
    const options = () => (
        {
            redirect: "error",
            signal: AbortSignal.timeout(Math.min(Math.floor(period / 3), 4000)),
        }
    );
    const health = await fetch(local, options()).catch(() => null);
    await health?.body?.cancel();
    const result = await fetch(
        report,
        {
            ...options(),
            method: "POST",
            headers: {"content-type": "application/json", authorization: `Bearer ${token}`},
            body: JSON.stringify({
                status: health?.ok
                    ? "operational"
                    : "unavailable",
            }),
        },
    ).catch(() => null);
    await result?.body?.cancel();
    if (!result?.ok) {
        console.error("Heartbeat failed", result?.status ?? "network error");
        if (result && [401, 403, 404].includes(result.status)) {
            process.exit(1);
        }
    }
    if (process.argv.includes("--once")) {
        process.exitCode =
            result?.ok
                ? 0
                : 1;
        break;
    }
    await delay(Math.max(
        5000,
        period - (
        Date.now() - started
               ),
    ));
} while (true);
