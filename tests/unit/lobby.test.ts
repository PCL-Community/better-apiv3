import { aggregateLobbyStatus } from "@/modules/lobby/service";
import { RedisHeartbeatStore } from "@/modules/lobby/stores";
import type Redis from "ioredis";
import { describe, expect, it } from "vitest";

describe("aggregateLobbyStatus", () => {
    it("returns unknown with no services", () => {
        expect(aggregateLobbyStatus([])).toBe("unknown");
    });

    it("returns operational when all services are operational", () => {
        expect(aggregateLobbyStatus([{ status: "operational" }, { status: "operational" }])).toBe(
            "operational",
        );
    });

    it("returns degraded when one service is degraded", () => {
        expect(aggregateLobbyStatus([{ status: "operational" }, { status: "degraded" }])).toBe(
            "degraded",
        );
    });

    it("returns unavailable when every non-maintenance service is unavailable", () => {
        expect(aggregateLobbyStatus([{ status: "unavailable" }, { status: "unavailable" }])).toBe(
            "unavailable",
        );
    });

    it("returns maintenance when every service is in maintenance", () => {
        expect(aggregateLobbyStatus([{ status: "maintenance" }, { status: "maintenance" }])).toBe(
            "maintenance",
        );
    });

    it("treats mixed maintenance as degraded", () => {
        expect(aggregateLobbyStatus([{ status: "maintenance" }, { status: "operational" }])).toBe(
            "degraded",
        );
    });

    it("returns unknown when observations are missing", () => {
        expect(aggregateLobbyStatus([{ status: "operational" }, { status: "unknown" }])).toBe(
            "unknown",
        );
    });
});

it("isolates corrupt heartbeat entries without hiding healthy services", async () => {
    const heartbeat = {
        observedAt: "2026-03-01T12:00:00Z",
        validUntil: "2026-03-01T12:01:00Z",
        status: "operational",
        reason: null,
    };
    const store = new RedisHeartbeatStore({
        mget: async () => [
            JSON.stringify(heartbeat),
            JSON.stringify({ ...heartbeat, observedAt: "broken" }),
            JSON.stringify({ ...heartbeat, status: "broken" }),
            JSON.stringify({ ...heartbeat, validUntil: heartbeat.observedAt }),
            "{",
        ],
    } as unknown as Redis);
    const result = await store.getMany(["healthy", "date", "status", "range", "json"]);
    expect([...result]).toEqual([["healthy", heartbeat]]);
});
