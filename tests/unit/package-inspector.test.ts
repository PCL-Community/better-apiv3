import {
    PackageInspectionError,
    parseDebControlStanza,
    parseTarListing,
    rpmSignatureFingerprints,
} from "@/modules/repositories/package-inspector";
import { describe, expect, it } from "vitest";

function expectInspectionError(fn: () => unknown, code: string) {
    try {
        fn();
    } catch (error) {
        expect(error).toBeInstanceOf(PackageInspectionError);
        expect((error as PackageInspectionError).code).toBe(code);
        return;
    }
    throw new Error(`expected PackageInspectionError ${code}`);
}

describe("RPM package signatures", () => {
    const key = "AB".repeat(20);
    const full = `OpenPGP V4 RSA/SHA256 signature, key fingerprint: ${key.toLowerCase()}: OK`;
    const legacy = `Header V4 RSA/SHA256 Signature, key ID ${key.slice(-8)}: OK`;

    it("matches full fingerprints and distinguishes legacy digest fields from signatures", () => {
        expect(
            rpmSignatureFingerprints(
                `Header ${full}
Legacy ${full}`,
                [key],
            ),
        ).toEqual([key]);
        expect(
            rpmSignatureFingerprints(
                `${legacy}
MD5 digest: OK
Header SHA1 digest: OK`,
                [key],
            ),
        ).toEqual([key]);
    });

    it("requires a verified signature and an unambiguous trusted key", () => {
        expectInspectionError(
            () => rpmSignatureFingerprints("Header SHA256 digest: OK", [key]),
            "RPM_PACKAGE_SIGNATURE_MISSING",
        );
        expectInspectionError(
            () => rpmSignatureFingerprints(full.replace("SHA256", "SHA1"), [key]),
            "RPM_PACKAGE_WEAK_SIGNATURE",
        );
        const collision = `CD${key.slice(2)}`;
        for (const [line, trusted] of [
            [full, [collision]],
            [legacy, [key, collision]],
        ] as const) {
            expectInspectionError(
                () => rpmSignatureFingerprints(line, [...trusted]),
                "RPM_PACKAGE_SIGNATURE_UNTRUSTED",
            );
        }
    });
});

describe("deb control parsing", () => {
    it("parses fields, multi-line continuations, and trims values", () => {
        const fields = parseDebControlStanza(
            [
                "Package: demo",
                "Version: 1.2.3",
                "Description: short summary",
                " extended line one",
                " extended line two",
                "Depends: libc6 (>= 2.31), libssl3",
            ].join("\n"),
        );
        expect(fields.Package).toBe("demo");
        expect(fields.Version).toBe("1.2.3");
        expect(fields.Depends).toBe("libc6 (>= 2.31), libssl3");
        expect(fields.Description).toBe("short summary\n extended line one\n extended line two");
    });

    it("rejects CR, NUL, malformed fields, and orphan continuation lines", () => {
        expectInspectionError(
            () => parseDebControlStanza("Package: demo\rVersion: 1.0"),
            "REPO_PACKAGE_CONTROL_INVALID",
        );
        expectInspectionError(
            () => parseDebControlStanza("Package: demo\0"),
            "REPO_PACKAGE_CONTROL_INVALID",
        );
        expectInspectionError(
            () => parseDebControlStanza("Package demo"),
            "REPO_PACKAGE_CONTROL_INVALID",
        );
        expectInspectionError(
            () => parseDebControlStanza(" extended without owner"),
            "REPO_PACKAGE_CONTROL_INVALID",
        );
        expectInspectionError(
            () => parseDebControlStanza("Bad Field: value"),
            "REPO_PACKAGE_CONTROL_INVALID",
        );
    });
});

describe("deb contents listing parsing", () => {
    it("counts files and uncompressed bytes", () => {
        const result = parseTarListing(
            [
                "-rw-r--r-- root/root 42 2026-01-01 00:00 ./usr/bin/demo",
                "drwxr-xr-x root/root 0 2026-01-01 00:00 ./usr/share/doc/demo",
                "lrwxrwxrwx root/root 0 2026-01-01 00:00 ./usr/bin/demo-link -> demo",
            ].join("\n"),
        );
        expect(result.fileCount).toBe(3);
        expect(result.uncompressedBytes).toBe(42);
    });

    it("rejects directory traversal, unsafe characters, and malformed lines", () => {
        expectInspectionError(
            () => parseTarListing("-rw-r--r-- root/root 1 2026-01-01 00:00 ../etc/passwd"),
            "REPO_PACKAGE_PATH_TRAVERSAL",
        );
        expectInspectionError(
            () => parseTarListing("-rw-r--r-- root/root 1 2026-01-01 00:00 ./usr\\bin\\demo"),
            "REPO_PACKAGE_PATH_UNSAFE",
        );
        expectInspectionError(
            () => parseTarListing("not a tar line"),
            "REPO_PACKAGE_CONTENTS_INVALID",
        );
        expectInspectionError(
            () =>
                parseTarListing(
                    "-rw-r--r-- root/root not-a-number 2026-01-01 00:00 ./usr/bin/demo",
                ),
            "REPO_PACKAGE_CONTENTS_INVALID",
        );
    });
});
