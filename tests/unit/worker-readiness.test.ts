import { expect, it, vi } from "vitest";
import { createDependencyProbe } from "../../worker/lib/readiness";

it("bounds worker readiness without piling up calls on a stalled dependency", async () => {
    vi.useFakeTimers();
    try {
        const stalled = Promise.withResolvers<void>();
        const probe = vi.fn().mockReturnValueOnce(stalled.promise).mockResolvedValue(undefined);
        const check = createDependencyProbe(probe);
        const batch = Promise.all([check(), check()]);
        await vi.advanceTimersByTimeAsync(1_500);
        expect(await batch).toEqual(["error", "error"]);
        expect(await check()).toBe("error");
        expect(probe).toHaveBeenCalledTimes(1);

        stalled.resolve();
        await vi.advanceTimersByTimeAsync(0);
        expect(await check()).toBe("ok");
        expect(probe).toHaveBeenCalledTimes(2);
    } finally {
        vi.useRealTimers();
    }
});
