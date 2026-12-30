import { databaseBudget } from "@/infrastructure/db";
import {
    AdmissionQueue,
    limited,
    reserve,
    isEmergencyAction,
} from "@/infrastructure/http/admission";
import { DependencyGuard } from "@/infrastructure/http/dependency";
import { peerAddress } from "@/infrastructure/http/rate-limit";
import { describe, expect, it, vi } from "vitest";

describe("request admission", () => {
    it("reserves database capacity without exceeding small or odd connection limits", () => {
        expect(databaseBudget(20)).toEqual({ public: 10, ordinary: 8, emergency: 2 });
        for (const total of [1, 2, 3, 5, 9, 12, 19, 99]) {
            const { ordinary, emergency, public: reads } = databaseBudget(total);
            expect(ordinary + emergency + reads).toBe(total);
            expect(ordinary).toBeGreaterThanOrEqual(1);
            if (total >= 3) {
                expect(emergency).toBeGreaterThanOrEqual(1);
            }
        }
    });
    it("keeps per-user and shared budgets separate, including failed work", async () => {
        const shared = { group: "remote" as const, max: 2 };
        const own = { group: "remote" as const, max: 1, key: "a" };
        const first = reserve(shared, own);
        try {
            await expect(limited([shared, own], async () => 0)).rejects.toMatchObject({
                status: 429,
            });
            await expect(
                limited([shared], async () => {
                    throw new Error("failed");
                }),
            ).rejects.toThrow("failed");
            const second = reserve(shared);
            try {
                expect(() => reserve(shared)).toThrow(expect.objectContaining({ status: 503 }));
                await expect(
                    limited([{ group: "emergency", max: 1 }], async () => 1),
                ).resolves.toBe(1);
            } finally {
                second();
            }
        } finally {
            first();
            first();
        }
        await expect(limited([shared, own], async () => 1)).resolves.toBe(1);
    });
    it("bounds cold loads, expires waiters and hands the slot to the next live request", async () => {
        vi.useFakeTimers();
        try {
            const queue = new AdmissionQueue("cache_load", 1, 1, 50);
            const held = Promise.withResolvers<void>();
            const first = queue.run(() => held.promise);
            const expired = vi.fn(async () => 0);
            const deadline = expect(queue.run(expired)).rejects.toMatchObject({ status: 503 });
            await expect(queue.run(async () => 1)).rejects.toMatchObject({ status: 503 });
            await vi.advanceTimersByTimeAsync(51);
            await deadline;
            const next = queue.run(async () => 2);
            held.resolve();
            await first;
            expect(await next).toBe(2);
            expect(expired).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });
    it("admits only one recovery probe after a dependency interruption", async () => {
        vi.useFakeTimers();
        try {
            const guard = new DependencyGuard(2, 1, 100);
            const read = vi.fn(async () => 3);
            const retry = () => true;
            await expect(
                guard.run(async () => {
                    throw new Error("busy");
                }, retry),
            ).rejects.toThrow("busy");
            await expect(guard.run(read, retry)).rejects.toMatchObject({ status: 503 });
            vi.advanceTimersByTime(100);
            const probe = Promise.withResolvers<number>();
            const result = guard.run(() => probe.promise, retry);
            await expect(guard.run(read, retry)).rejects.toMatchObject({ status: 503 });
            probe.resolve(2);
            expect(await result).toBe(2);
            expect(await guard.run(read, retry)).toBe(3);
            expect(read).toHaveBeenCalledTimes(1);
        } finally {
            vi.useRealTimers();
        }
    });
    it("uses the socket peer unless a forwarding peer is configured", () => {
        expect(peerAddress("::ffff:192.0.2.111", "203.0.113.1")).toBe("192.0.2.111");
        expect(peerAddress("2001:0db8:0000::1")).toBe("2001:db8::1");
    });
    it("keeps retry traffic out of the emergency lane", () => {
        const project = "/api/v3/organizations/org/projects/pr";
        expect(isEmergencyAction("POST", project + "/jobs/job/cancellations")).toBe(true);
        expect(isEmergencyAction("POST", project + "/automation/ch/plans/plan/pause")).toBe(true);
        expect(isEmergencyAction("POST", project + "/automation/ch/plans/plan/retry")).toBe(false);
    });
});
