import { apiFetch } from "@/lib/api";
import { afterEach, describe, expect, it, vi } from "vitest";

function waitForAbort(signal: AbortSignal) {
    return new Promise<never>((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
}

describe("admin JSON requests", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    it.each([200, 500])("times out a stalled HTTP %i body", async (status) => {
        vi.useFakeTimers();
        vi.stubGlobal("fetch",
            async (_url: string, init: RequestInit) => (
                {
                    status,
                    ok: status === 200,
                    json: () => waitForAbort(init.signal!),
                }
            ),
        );
        const expected = expect(apiFetch("/test")).rejects.toMatchObject({
            code: "REQUEST_TIMEOUT",
        });
        await vi.advanceTimersByTimeAsync(30_000);
        await expected;
        expect(vi.getTimerCount()).toBe(0);
    });

    it("preserves caller cancellation and releases the deadline", async () => {
        vi.useFakeTimers();
        vi.stubGlobal("fetch", (_url: string, init: RequestInit) => waitForAbort(init.signal!));
        const controller = new AbortController();
        const pending = apiFetch("/test", { signal: controller.signal });
        controller.abort();
        await expect(pending).rejects.toBe(controller.signal.reason);
        expect(vi.getTimerCount()).toBe(0);
    });
});
