import {
    aptPoolPrefix,
    aptPoolRelativePath,
    buildAptSnapshotMetadata,
} from "@/modules/repositories/apt";
import { describe, expect, it } from "vitest";

const NOW = new Date("2026-01-15T00:00:00.000Z");
const VALID_UNTIL = new Date("2026-01-29T00:00:00.000Z");

function samplePackage() {
    return {
        packageName: "demo",
        packageVersion: "1.2.3",
        repoArch: "amd64" as const,
        fileName: "demo_1.2.3_amd64.deb",
        verifiedSha256: "a".repeat(64),
        verifiedSha512: "b".repeat(128),
        verifiedSize: 1234,
        controlMetadata: {
            Architecture: "amd64",
            Section: "utils",
            Depends: "libc6 (>= 2.31)",
            Description: "Demo package\n with a wrapped description",
        },
    };
}

describe("APT repository metadata generation", () => {
    it("builds deterministic Packages, by-hash entries, and Release metadata", async () => {
        const input = {
            origin: "Test Origin",
            label: "Test Label",
            channelSlug: "stable",
            component: "main",
            now: NOW,
            validUntil: VALID_UNTIL,
            packages: [samplePackage()],
        };
        const first = await buildAptSnapshotMetadata(input);
        const second = await buildAptSnapshotMetadata(input);

        expect(first.releaseBytes.equals(second.releaseBytes)).toBe(true);
        expect(first.releaseSha256).toBe(second.releaseSha256);
        for (const file of first.files) {
            const twin = second.files.find((entry) => entry.logicalPath === file.logicalPath);
            expect(twin).toBeTruthy();
            expect(file.content.equals(twin!.content)).toBe(true);
        }

        const release = first.releaseBytes.toString("utf8");
        expect(release).toContain("Origin: Test Origin");
        expect(release).toContain("Label: Test Label");
        expect(release).toContain("Suite: stable");
        expect(release).toContain("Codename: stable");
        expect(release).toContain("Date: Thu, 15 Jan 2026 00:00:00 GMT");
        expect(release).toContain("Valid-Until: Thu, 29 Jan 2026 00:00:00 GMT");
        expect(release).toContain("Architectures: amd64 arm64");
        expect(release).toContain("Components: main");
        expect(release).toContain("Acquire-By-Hash: yes");
        expect(release).toContain("SHA256:");
        expect(release).toContain("SHA512:");
        expect(release).toContain("main/binary-amd64/Packages");
        expect(release).toContain("main/binary-arm64/Packages");

        const packages = first.files.find(
            (file) => file.logicalPath === "dists/stable/main/binary-amd64/Packages",
        );
        expect(packages).toBeTruthy();
        const text = packages!.content.toString("utf8");
        expect(text).toContain("Package: demo");
        expect(text).toContain("Version: 1.2.3");
        expect(text).toContain("Architecture: amd64");
        expect(text).toContain("Depends: libc6 (>= 2.31)");
        expect(text).toContain("Description: Demo package");
        expect(text).toContain(" with a wrapped description");
        expect(text).toContain(
            "Filename: pool/main/d/demo/demo_1.2.3_amd64.deb",
        );
        expect(text).toContain("Size: 1234");
        expect(text).toContain(`SHA256: ${"a".repeat(64)}`);
        expect(text).toContain(`SHA512: ${"b".repeat(128)}`);

        const byHash = first.files.filter((file) => file.logicalPath.includes("/by-hash/SHA256/"));
        expect(byHash.length).toBeGreaterThan(0);
        for (const file of byHash) {
            expect(file.logicalPath.endsWith(`/by-hash/SHA256/${file.sha256}`)).toBe(true);
            expect(file.isImmutable).toBe(true);
        }
        const packageIndexByHash = byHash.find(
            (file) => file.logicalPath
                      === `dists/stable/main/binary-amd64/by-hash/SHA256/${packages!.sha256}`,
        );
        expect(packageIndexByHash?.content.equals(packages!.content)).toBe(true);

        const gz = first.files.find(
            (file) => file.logicalPath === "dists/stable/main/binary-amd64/Packages.gz",
        );
        expect(gz).toBeTruthy();
        // gzip MTIME is zeroed for reproducibility.
        expect([...gz!.content.subarray(4, 8)]).toEqual([0, 0, 0, 0]);

        const releaseFile = first.files.find(
            (file) => file.logicalPath === "dists/stable/Release",
        );
        expect(releaseFile?.sha256).toBe(first.releaseSha256);
        expect(releaseFile?.content.equals(first.releaseBytes)).toBe(true);
    });

    it("keeps architectures independent and tolerates an empty architecture", async () => {
        const built = await buildAptSnapshotMetadata({
            origin: "Origin",
            label: "Label",
            channelSlug: "beta",
            component: "main",
            architectures: ["amd64", "arm64"],
            now: NOW,
            validUntil: VALID_UNTIL,
            packages: [samplePackage()],
        });
        const amd64 = built.files.find(
            (file) => file.logicalPath === "dists/beta/main/binary-amd64/Packages",
        )!;
        const arm64 = built.files.find(
            (file) => file.logicalPath === "dists/beta/main/binary-arm64/Packages",
        )!;
        expect(amd64.content.toString("utf8")).toContain("Package: demo");
        expect(arm64.content.length).toBe(0);
        expect(built.releaseBytes.toString("utf8")).toContain(
            ` ${arm64.sha256} `,
        );
    });

    it("maps Debian pool prefixes for regular and library package names", () => {
        expect(aptPoolPrefix("demo")).toBe("d");
        expect(aptPoolPrefix("libssl3")).toBe("libs");
        expect(aptPoolPrefix("libc6")).toBe("libc");
        expect(
            aptPoolRelativePath("main", "demo", "demo_1.2.3_amd64.deb"),
        ).toBe("pool/main/d/demo/demo_1.2.3_amd64.deb");
        expect(
            aptPoolRelativePath("main", "libssl3", "libssl3_3.0.0_amd64.deb"),
        ).toBe("pool/main/libs/libssl3/libssl3_3.0.0_amd64.deb");
    });
});
