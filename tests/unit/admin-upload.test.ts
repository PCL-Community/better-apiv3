import { uploadSessionFile } from "@/app/admin/organizations/[orgId]/projects/[projectId]/releases/upload-session";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
    vi.unstubAllGlobals();
});

it("cancels in-flight parts and aborts the session after a part fails", async () => {
    const requests: string[] = [];
    const aborted: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
        requests.push(url);
        if (url.endsWith("/aborts")) {
            return new Response(null, { status: 204 });
        }
        if (url === "/part/1") {
            return new Response(null, { status: 503 });
        }
        return new Promise<never>((_, reject) => {
            init.signal?.addEventListener("abort", () => {
                aborted.push(url);
                reject(init.signal?.reason);
            }, { once: true });
        });
    });
    const onProgress = vi.fn();
    const file = new File(["1234"], "build.zip");
    await expect(uploadSessionFile({
        organizationId: "org",
        projectId: "project",
        file,
        onProgress,
        session: {
            id: "upload",
            purpose: "artifact",
            state: "active",
            fileName: file.name,
            size: file.size,
            sha256: "",
            partSize: 1,
            partCount: 4,
            createdAt: "",
            expiresAt: "",
            upload: {
                mode: "presigned",
                uploadId: "multipart",
                parts: [1, 2, 3, 4].map((partNumber) => (
                    {
                        partNumber,
                        url: `/part/${partNumber}`,
                    }
                )),
            },
        },
    })).rejects.toThrow("Failed to upload part 1");
    expect(aborted).toEqual(["/part/2", "/part/3"]);
    expect(requests).not.toContain("/part/4");
    expect(requests.at(-1)).toMatch(/\/upload-sessions\/upload\/aborts$/);
    expect(onProgress).not.toHaveBeenCalled();
});
