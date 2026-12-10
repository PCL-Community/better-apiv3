import {
    buildOpenPgpKeyringArmor,
    buildOpenPgpKeyringBinary,
    encodeOpenPgpArmor,
    inspectOpenPgpPublicKey,
} from "@/infrastructure/signing/openpgp";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

function newFormatPacket(tag: number, body: Buffer): Buffer {
    const header = 0xc0 | (
        tag & 0x3f
    );
    if (body.length < 192) {
        return Buffer.concat([Buffer.from([header, body.length]), body]);
    }
    if (body.length < 8384) {
        const adj = body.length - 192;
        return Buffer.concat([
            Buffer.from([header,
                (
                    adj >> 8
                ) + 192,
                adj & 0xff,
            ]),
            body,
        ]);
    }
    const lenBuf = Buffer.alloc(5);
    lenBuf[0] = 255;
    lenBuf.writeUInt32BE(body.length, 1);
    return Buffer.concat([Buffer.from([header]), lenBuf, body]);
}

function buildV4PublicKeyBody(algo: number, modulusBits?: number): Buffer {
    const body = Buffer.alloc(algo <= 3
        ? 6 + Math.ceil((
                            modulusBits ?? 4096
                        ) / 8) + 4
        : 39);
    body[0] = 4; // v4
    body.writeUInt32BE(1_760_000_000, 1);
    body[5] = algo;
    if (algo <= 3 && modulusBits) {
        body.writeUInt16BE(modulusBits, 6);
        body[8] = 0x80; // MSB
    }
    return body;
}

function buildV6PublicKeyBody(algo: number, keyMaterialLen = 32): Buffer {
    const body = Buffer.alloc(10 + keyMaterialLen);
    body[0] = 6; // v6
    body.writeUInt32BE(1_760_000_000, 1);
    body[5] = algo;
    body.writeUInt32BE(keyMaterialLen, 6);
    body.fill(0xab, 10);
    return body;
}

function buildSignaturePacketBody(version: number, hashAlgo: number): Buffer {
    return Buffer.from([version, 0x13, 1, hashAlgo, 0, 0, 0, 0]);
}

describe("OpenPGP certificate inspection & PQC policy", () => {
    it("accepts OpenPGP v4 RSA-4096 public keys and normalizes fingerprint and armor", () => {
        const pubBody = buildV4PublicKeyBody(1, 4096);
        const sigBody = buildSignaturePacketBody(4, 10); // SHA-512
        const cert = Buffer.concat([
            newFormatPacket(6, pubBody),
            newFormatPacket(2, sigBody),
        ]);
        const armored = encodeOpenPgpArmor(cert);
        const expectedPrefix = Buffer.alloc(3);
        expectedPrefix[0] = 0x99;
        expectedPrefix.writeUInt16BE(pubBody.length, 1);
        const expectedFp = createHash("sha1")
            .update(expectedPrefix)
            .update(pubBody)
            .digest("hex");

        const inspected = inspectOpenPgpPublicKey(armored, "openpgp-rsa4096");
        expect(inspected.scheme).toBe("openpgp-rsa4096");
        expect(inspected.fingerprint).toBe(expectedFp);
        expect(inspected.fingerprint).toHaveLength(40);
        expect(inspected.armored).toContain("-----BEGIN PGP PUBLIC KEY BLOCK-----");

        const combinedBin = buildOpenPgpKeyringBinary([inspected.binaryBase64]);
        expect(combinedBin.equals(cert)).toBe(true);
        const combinedArmor = buildOpenPgpKeyringArmor([inspected.armored]);
        expect(combinedArmor).toContain("-----BEGIN PGP PUBLIC KEY BLOCK-----");
    });

    it("accepts OpenPGP v6 RFC 9980 ML-DSA-87+Ed448 public keys", () => {
        const pqcBody = buildV6PublicKeyBody(36, 64);
        const sigBody = buildSignaturePacketBody(6, 10);
        const cert = Buffer.concat([
            newFormatPacket(6, pqcBody),
            newFormatPacket(2, sigBody),
        ]);

        const expectedPrefix = Buffer.alloc(5);
        expectedPrefix[0] = 0x9b;
        expectedPrefix.writeUInt32BE(pqcBody.length, 1);
        const expectedFp = createHash("sha256")
            .update(expectedPrefix)
            .update(pqcBody)
            .digest("hex");

        const inspected = inspectOpenPgpPublicKey(
            encodeOpenPgpArmor(cert),
            "openpgp-pqc-mldsa87",
        );
        expect(inspected.scheme).toBe("openpgp-pqc-mldsa87");
        expect(inspected.fingerprint).toBe(expectedFp);
        expect(inspected.fingerprint).toHaveLength(64);
    });

    it("rejects RSA-2048, DSA, Ed25519-only, SHA-1 self-signatures, and private key blocks", () => {
        const rsa2048 = newFormatPacket(6, buildV4PublicKeyBody(1, 2048));
        expect(() => inspectOpenPgpPublicKey(rsa2048)).toThrow(/4096/);

        const dsa = newFormatPacket(6, buildV4PublicKeyBody(17));
        expect(() => inspectOpenPgpPublicKey(dsa)).toThrow(/不支持/);

        const ed25519 = newFormatPacket(6, buildV4PublicKeyBody(22));
        expect(() => inspectOpenPgpPublicKey(ed25519)).toThrow(/不支持/);

        const sha1Signed = Buffer.concat([
            newFormatPacket(6, buildV4PublicKeyBody(1, 4096)),
            newFormatPacket(2, buildSignaturePacketBody(4, 2)), // SHA-1
        ]);
        expect(() => inspectOpenPgpPublicKey(sha1Signed)).toThrow(/弱哈希/);

        const privateBlock = encodeOpenPgpArmor(rsa2048, "PRIVATE KEY BLOCK");
        expect(() => inspectOpenPgpPublicKey(privateBlock)).toThrow(/私钥/);

        const secretPacket = newFormatPacket(5, buildV4PublicKeyBody(1, 4096));
        expect(() => inspectOpenPgpPublicKey(secretPacket)).toThrow(/Tag 6|私钥/);
    });
});
