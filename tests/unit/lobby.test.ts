import { aggregateLobbyStatus } from "@/modules/lobby/service";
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
