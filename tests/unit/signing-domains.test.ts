import {
    parseSigningPublicKey,
    signManifest,
    verifyManifestSignature,
} from "@/infrastructure/signing/manifest";
import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";

describe("domain-separated signing (manifest vs sparkle)", () => {
    it(
        "isolates ML-DSA-87 and RSA-4096 signatures between apiv3-manifest-v1 and apiv3-sparkle-v1",
        () => {
            const mldsa = generateKeyPairSync("ml-dsa-87");
            const rsa = generateKeyPairSync("rsa", { modulusLength: 4096 });

            const mldsaPubPem = mldsa.publicKey.export({ type: "spki", format: "pem" }).toString();
            const rsaPubPem = rsa.publicKey.export({ type: "spki", format: "pem" }).toString();

            const parsedMldsa = parseSigningPublicKey(mldsaPubPem, "ml-dsa-87");
            const parsedRsa = parseSigningPublicKey(rsaPubPem, "rsa-4096");

            const payload = new TextEncoder().encode("identical-bytes-across-domains");

            const manifestMldsaSig = signManifest({
                bytes: payload,
                scheme: "ml-dsa-87",
                privateKey: mldsa.privateKey,
                domain: "manifest",
            }).toString("base64");
            const manifestRsaSig = signManifest({
                bytes: payload,
                scheme: "rsa-4096",
                privateKey: rsa.privateKey,
                domain: "manifest",
            }).toString("base64");

            const sparkleMldsaSig = signManifest({
                bytes: payload,
                scheme: "ml-dsa-87",
                privateKey: mldsa.privateKey,
                domain: "sparkle",
            }).toString("base64");
            const sparkleRsaSig = signManifest({
                bytes: payload,
                scheme: "rsa-4096",
                privateKey: rsa.privateKey,
                domain: "sparkle",
            }).toString("base64");

            // Same domain verifies
            expect(
                verifyManifestSignature({
                    bytes: payload,
                    scheme: "ml-dsa-87",
                    publicKeyDer: parsedMldsa.derBase64,
                    signatureBase64: manifestMldsaSig,
                    domain: "manifest",
                }),
            ).toBe(true);
            expect(
                verifyManifestSignature({
                    bytes: payload,
                    scheme: "rsa-4096",
                    publicKeyDer: parsedRsa.derBase64,
                    signatureBase64: manifestRsaSig,
                    domain: "manifest",
                }),
            ).toBe(true);
            expect(
                verifyManifestSignature({
                    bytes: payload,
                    scheme: "ml-dsa-87",
                    publicKeyDer: parsedMldsa.derBase64,
                    signatureBase64: sparkleMldsaSig,
                    domain: "sparkle",
                }),
            ).toBe(true);
            expect(
                verifyManifestSignature({
                    bytes: payload,
                    scheme: "rsa-4096",
                    publicKeyDer: parsedRsa.derBase64,
                    signatureBase64: sparkleRsaSig,
                    domain: "sparkle",
                }),
            ).toBe(true);

            // Cross-domain replay MUST fail for both ML-DSA-87 and RSA-4096
            expect(
                verifyManifestSignature({
                    bytes: payload,
                    scheme: "ml-dsa-87",
                    publicKeyDer: parsedMldsa.derBase64,
                    signatureBase64: manifestMldsaSig,
                    domain: "sparkle",
                }),
            ).toBe(false);
            expect(
                verifyManifestSignature({
                    bytes: payload,
                    scheme: "rsa-4096",
                    publicKeyDer: parsedRsa.derBase64,
                    signatureBase64: manifestRsaSig,
                    domain: "sparkle",
                }),
            ).toBe(false);
            expect(
                verifyManifestSignature({
                    bytes: payload,
                    scheme: "ml-dsa-87",
                    publicKeyDer: parsedMldsa.derBase64,
                    signatureBase64: sparkleMldsaSig,
                    domain: "manifest",
                }),
            ).toBe(false);
            expect(
                verifyManifestSignature({
                    bytes: payload,
                    scheme: "rsa-4096",
                    publicKeyDer: parsedRsa.derBase64,
                    signatureBase64: sparkleRsaSig,
                    domain: "manifest",
                }),
            ).toBe(false);
        },
    );
});
