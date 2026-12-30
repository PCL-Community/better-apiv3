import * as runtime from "@/infrastructure/config";
import {
    cleanupStaleUploads,
    withUploadReservation,
} from "@/infrastructure/storage/upload-capacity";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

const request = { planId: "a", projectId: "one", bytes: 3, signal: new AbortController().signal };

afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
});

it("accounts for concurrent files by plan, project, and shared temporary space", async () => {
    const config = runtime.getConfig();
    vi.spyOn(runtime, "getConfig").mockReturnValue({
        ...config,
        upload: {
            ...config.upload,
            maxConcurrentPerPlan: 1,
            maxConcurrentPerProject: 2,
            maxTemporaryStorage: 7,
            maxFileSize: 7,
            reservedDiskSpace: 0,
        },
    });
    const accept = async () => true;
    let file = "";
    await withUploadReservation(request, async (a) => {
        file = a.path;
        await writeFile(file, "abc");
        await a.received(3);
        a.endRead();
        await expect(withUploadReservation(request, accept)).rejects.toMatchObject({ status: 429 });
        await withUploadReservation({ ...request, planId: "b" }, async () => {
            await expect(
                withUploadReservation({ ...request, planId: "c" }, accept),
            ).rejects.toMatchObject({ status: 429 });
            await expect(
                withUploadReservation({ ...request, planId: "c", projectId: "two" }, accept),
            ).rejects.toMatchObject({ status: 503 });
        });
    });
    await expect(stat(file)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(withUploadReservation(request, accept)).resolves.toBe(true);
});

it("fails a stalled transfer, removes the partial file and returns the slot", async () => {
    const config = runtime.getConfig();
    vi.spyOn(runtime, "getConfig").mockReturnValue({
        ...config,
        upload: {
            ...config.upload,
            maxConcurrent: 1,
            maxConcurrentPerProject: 1,
            maxConcurrentPerPlan: 1,
            idleTimeout: 5,
            reservedDiskSpace: 0,
        },
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let file = "";
    await expect(
        withUploadReservation(request, async (lease) => {
            file = lease.path;
            await writeFile(file, "a");
            await lease.received(1);
            vi.advanceTimersByTime(5001);
            lease.signal.throwIfAborted();
        }),
    ).rejects.toMatchObject({ code: "UPLOAD_TIMEOUT" });
    await expect(stat(file)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(withUploadReservation(request, async () => true)).resolves.toBe(true);
});

it("sweeps only expired leases after a restart", async () => {
    const base = await mkdtemp(join(tmpdir(), "upload-recovery-test-"));
    vi.stubEnv("TMPDIR", base);
    try {
        const dir = (offset: number) =>
            mkdtemp(join(base, "better-apiv3-upload-" + (Date.now() + offset) + "-"));
        const stale = await dir(-1000);
        const active = await dir(60000);
        await writeFile(join(stale, "part"), "abc");
        await cleanupStaleUploads();
        await expect(stat(stale)).rejects.toMatchObject({ code: "ENOENT" });
        expect((await stat(active)).isDirectory()).toBe(true);
    } finally {
        vi.unstubAllEnvs();
        await rm(base, { recursive: true, force: true });
    }
});
