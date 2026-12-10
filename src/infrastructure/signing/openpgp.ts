import { getEnv } from "@/infrastructure/env";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const OPENPGP_SCHEMES = ["openpgp-rsa4096", "openpgp-pqc-mldsa87"] as const;
export type OpenPgpScheme = (typeof OPENPGP_SCHEMES)[number];

// RFC 4880 / RFC 9580 / RFC 9980 algorithm identifiers
const RSA_ALGOS = new Set([1, 2, 3]);
const MLDSA87_ED448_ALGO = 36; // IETF RFC 9980: ML-DSA-87 + Ed448
const WEAK_HASH_ALGOS = new Set([1, 2, 3]); // MD5, SHA-1, RIPEMD-160

const SEQUOIA_CRYPTO_POLICY_TOML = /* language=TOML */ `
[hash_algorithms]
md5 = "never"
sha1.collision_resistance = "never"
sha1.second_preimage_resistance = "never"
ripemd160 = "never"

[asymmetric_algorithms]
rsa1024 = "never"
rsa2048 = "never"
rsa3072 = "never"
dsa1024 = "never"
dsa2048 = "never"
dsa3072 = "never"
dsa4096 = "never"
`.trimStart();

export type InspectedOpenPgpKey = {
    fingerprint: string;
    subkeyFingerprints: string[];
    allFingerprints: string[];
    scheme: OpenPgpScheme;
    armored: string;
    binaryBase64: string;
};

function crc24(data: Uint8Array): number {
    let crc = 0xb704ce;
    for (const byte of data) {
        crc ^= byte << 16;
        for (let i = 0; i < 8; i += 1) {
            crc <<= 1;
            if (crc & 0x1000000) {
                crc ^= 0x1864cfb;
            }
        }
    }
    return crc & 0xffffff;
}

export function encodeOpenPgpArmor(
    binary: Uint8Array,
    blockType = "PUBLIC KEY BLOCK",
): string {
    const b64 = Buffer.from(binary).toString("base64");
    const wrapped = b64.match(/.{1,64}/g)?.join("\n") ?? "";
    const checksum = Buffer.alloc(3);
    checksum.writeUIntBE(crc24(binary), 0, 3);
    return [
        `-----BEGIN PGP ${blockType}-----`,
        "",
        wrapped,
        `=${checksum.toString("base64")}`,
        `-----END PGP ${blockType}-----`,
        "",
    ].join("\n");
}

function decodeAsciiArmor(armored: string): Buffer {
    if (armored.includes("PRIVATE KEY BLOCK")) {
        throw new Error("禁止导入包含私钥的 OpenPGP 证书");
    }
    const beginMatch = armored.match(/-----BEGIN PGP PUBLIC KEY BLOCK-----\r?\n/);
    const endMatch = armored.match(/\r?\n-----END PGP PUBLIC KEY BLOCK-----/);
    if (!beginMatch || beginMatch.index === undefined || !endMatch || endMatch.index
        === undefined) {
        throw new Error("无效的 OpenPGP ASCII Armor 公钥块");
    }
    const bodyStart = beginMatch.index + beginMatch[0].length;
    if (endMatch.index <= bodyStart) {
        throw new Error("OpenPGP 公钥块内容为空");
    }
    const inner = armored.slice(bodyStart, endMatch.index);
    const lines = inner.split(/\r?\n/);
    // Skip armor header lines until the first empty line (or treat everything as base64 if no
    // headers).
    let idx = 0;
    const firstNonEmpty = lines.findIndex((line) => line.trim().length > 0);
    if (firstNonEmpty >= 0 && /^[A-Za-z0-9-]+:\s/.test(lines[firstNonEmpty]!)) {
        const blankAfterHeaders = lines.findIndex(
            (line, i) => i > firstNonEmpty && line.trim().length === 0,
        );
        if (blankAfterHeaders < 0) {
            throw new Error("OpenPGP Armor 头部缺少空行分隔符");
        }
        idx = blankAfterHeaders + 1;
    }

    const base64Lines: string[] = [];
    let expectedCrc: number | null = null;
    for (let i = idx; i < lines.length; i += 1) {
        const trimmed = lines[i]!.trim();
        if (!trimmed) {
            continue;
        }
        if (trimmed.startsWith("=")) {
            const crcBytes = Buffer.from(trimmed.slice(1), "base64");
            if (crcBytes.length !== 3) {
                throw new Error("OpenPGP Armor CRC24 校验和格式错误");
            }
            expectedCrc = crcBytes.readUIntBE(0, 3);
            break;
        }
        base64Lines.push(trimmed);
    }

    const raw = Buffer.from(base64Lines.join(""), "base64");
    if (raw.length === 0) {
        throw new Error("OpenPGP 公钥数据为空");
    }
    if (expectedCrc !== null && crc24(raw) !== expectedCrc) {
        throw new Error("OpenPGP Armor CRC24 校验失败");
    }
    return raw;
}

type ParsedPacket = {
    tag: number;
    body: Buffer;
};

function parseOpenPgpPackets(bytes: Buffer): ParsedPacket[] {
    const packets: ParsedPacket[] = [];
    let offset = 0;
    while (offset < bytes.length) {
        const header = bytes[offset]!;
        offset += 1;
        if ((
                header & 0x80
            ) === 0) {
            throw new Error("无效的 OpenPGP 数据包头");
        }
        let tag: number;
        let bodyLen: number;
        if ((
                header & 0x40
            ) !== 0) {
            // New format packet header (RFC 4880 §4.2.2)
            tag = header & 0x3f;
            if (offset >= bytes.length) {
                throw new Error("OpenPGP 数据包长度截断");
            }
            const l0 = bytes[offset]!;
            offset += 1;
            if (l0 < 192) {
                bodyLen = l0;
            } else if (l0 < 224) {
                if (offset >= bytes.length) {
                    throw new Error("OpenPGP 数据包长度截断");
                }
                bodyLen = (
                              (
                                  l0 - 192
                              ) << 8
                          ) + bytes[offset]! + 192;
                offset += 1;
            } else if (l0 === 255) {
                if (offset + 4 > bytes.length) {
                    throw new Error("OpenPGP 数据包长度截断");
                }
                bodyLen = bytes.readUInt32BE(offset);
                offset += 4;
            } else {
                throw new Error("不支持部分长度编码的 OpenPGP 公钥包");
            }
        } else {
            // Old format packet header
            tag = (
                      header >> 2
                  ) & 0x0f;
            const lenType = header & 0x03;
            if (lenType === 0) {
                if (offset + 1 > bytes.length) {
                    throw new Error("OpenPGP 数据包长度截断");
                }
                bodyLen = bytes[offset]!;
                offset += 1;
            } else if (lenType === 1) {
                if (offset + 2 > bytes.length) {
                    throw new Error("OpenPGP 数据包长度截断");
                }
                bodyLen = bytes.readUInt16BE(offset);
                offset += 2;
            } else if (lenType === 2) {
                if (offset + 4 > bytes.length) {
                    throw new Error("OpenPGP 数据包长度截断");
                }
                bodyLen = bytes.readUInt32BE(offset);
                offset += 4;
            } else {
                bodyLen = bytes.length - offset;
            }
        }

        if (offset + bodyLen > bytes.length) {
            throw new Error("OpenPGP 数据包体越界");
        }
        packets.push({
            tag,
            body: bytes.subarray(offset, offset + bodyLen),
        });
        offset += bodyLen;
    }
    return packets;
}

function inspectPublicKeyPacket(body: Buffer): {
    fingerprint: string;
    scheme: OpenPgpScheme;
} {
    if (body.length < 6) {
        throw new Error("OpenPGP 公钥数据包过短");
    }
    const version = body[0]!;
    let algo: number;
    let keyMaterialOffset: number;
    let fingerprint: string;

    if (version === 4) {
        algo = body[5]!;
        keyMaterialOffset = 6;
        const prefix = Buffer.alloc(3);
        prefix[0] = 0x99;
        prefix.writeUInt16BE(body.length, 1);
        fingerprint = createHash("sha1").update(prefix).update(body).digest("hex");
    } else if (version === 6) {
        if (body.length < 10) {
            throw new Error("OpenPGP v6 公钥数据包过短");
        }
        algo = body[5]!;
        const pubLen = body.readUInt32BE(6);
        if (10 + pubLen > body.length) {
            throw new Error("OpenPGP v6 公钥字段长度越界");
        }
        keyMaterialOffset = 10;
        const prefix = Buffer.alloc(5);
        prefix[0] = 0x9b;
        prefix.writeUInt32BE(body.length, 1);
        fingerprint = createHash("sha256").update(prefix).update(body).digest("hex");
    } else {
        throw new Error(`不支持的 OpenPGP 公钥版本: v${version}`);
    }

    if (RSA_ALGOS.has(algo)) {
        if (keyMaterialOffset + 2 > body.length) {
            throw new Error("RSA 公钥缺少模数 MPI");
        }
        const modulusBits = body.readUInt16BE(keyMaterialOffset);
        if (modulusBits < 4096) {
            throw new Error(`RSA 公钥长度为 ${modulusBits} 位，必须至少为 4096 位`);
        }
        return { fingerprint, scheme: "openpgp-rsa4096" };
    }

    if (algo === MLDSA87_ED448_ALGO) {
        if (version !== 6) {
            throw new Error("RFC 9980 ML-DSA-87+Ed448 公钥必须使用 OpenPGP v6 格式");
        }
        return { fingerprint, scheme: "openpgp-pqc-mldsa87" };
    }

    throw new Error(
        `不支持的 OpenPGP 公钥算法 (${algo})：仅允许 RSA >= 4096 或 RFC 9980 ML-DSA-87+Ed448`,
    );
}

function validateSignaturePacketHash(body: Buffer): void {
    if (body.length < 4) {
        return;
    }
    const version = body[0]!;
    if (version === 4 || version === 6) {
        const hashAlgo = body[3]!;
        if (WEAK_HASH_ALGOS.has(hashAlgo)) {
            throw new Error("OpenPGP 证书包含弱哈希算法（MD5/SHA-1/RIPEMD-160）自签名，已拒绝");
        }
    } else if (version === 3) {
        throw new Error("不支持过时的 OpenPGP v3 签名包");
    }
}

export function inspectOpenPgpPublicKey(
    input: string | Uint8Array,
    expectedScheme?: OpenPgpScheme,
): InspectedOpenPgpKey {
    let raw: Buffer;
    if (typeof input === "string") {
        const trimmed = input.trim();
        if (!trimmed) {
            throw new Error("OpenPGP 公钥为空");
        }
        if (trimmed.includes("PRIVATE KEY BLOCK")) {
            throw new Error("禁止导入包含私钥的 OpenPGP 证书");
        }
        if (trimmed.includes("-----BEGIN PGP PUBLIC KEY BLOCK-----")) {
            raw = decodeAsciiArmor(trimmed);
        } else if (/^[A-Za-z0-9+/=\r\n]+$/.test(trimmed)) {
            raw = Buffer.from(trimmed.replace(/\s+/g, ""), "base64");
        } else {
            throw new Error("无法解析 OpenPGP 公钥，请提供 ASCII Armored 公钥或 Base64 证书");
        }
    } else {
        raw = Buffer.from(input);
    }

    if (raw.length === 0) {
        throw new Error("OpenPGP 公钥数据为空");
    }

    const packets = parseOpenPgpPackets(raw);
    if (packets.length === 0 || packets[0]!.tag !== 6) {
        throw new Error("OpenPGP 证书必须以主公钥包（Tag 6）开头");
    }

    let primaryInfo: { fingerprint: string; scheme: OpenPgpScheme } | null = null;
    const subkeyFingerprints: string[] = [];
    const subkeySchemes: OpenPgpScheme[] = [];

    for (const packet of packets) {
        if (packet.tag === 5 || packet.tag === 7) {
            throw new Error("禁止导入包含私钥的 OpenPGP 证书");
        }
        if (packet.tag === 6) {
            if (primaryInfo) {
                throw new Error("一次只能登记一把 OpenPGP 主证书公钥");
            }
            primaryInfo = inspectPublicKeyPacket(packet.body);
        } else if (packet.tag === 14) {
            const subInfo = inspectPublicKeyPacket(packet.body);
            subkeyFingerprints.push(subInfo.fingerprint);
            subkeySchemes.push(subInfo.scheme);
        } else if (packet.tag === 2) {
            validateSignaturePacketHash(packet.body);
        }
    }

    if (!primaryInfo) {
        throw new Error("OpenPGP 证书缺少主公钥");
    }

    if (expectedScheme) {
        const matchesPrimaryOrSubkey =
            primaryInfo.scheme === expectedScheme || subkeySchemes.includes(expectedScheme);
        if (!matchesPrimaryOrSubkey) {
            throw new Error(`OpenPGP 公钥算法与声明方案 ${expectedScheme} 不匹配`);
        }
    }

    const allFingerprints = Array.from(
        new Set([primaryInfo.fingerprint, ...subkeyFingerprints]),
    );

    return {
        fingerprint: primaryInfo.fingerprint,
        subkeyFingerprints,
        allFingerprints,
        scheme: expectedScheme ?? primaryInfo.scheme,
        armored: encodeOpenPgpArmor(raw),
        binaryBase64: raw.toString("base64"),
    };
}

export function buildOpenPgpKeyringBinary(binaryBase64List: string[]): Buffer {
    return Buffer.concat(binaryBase64List.map((entry) => Buffer.from(entry, "base64")));
}

export function buildOpenPgpKeyringArmor(armoredList: string[]): string {
    const raw = Buffer.concat(
        armoredList.map((entry) => Buffer.from(
            inspectOpenPgpPublicKey(entry).binaryBase64,
            "base64",
        )),
    );
    return raw.length > 0
        ? encodeOpenPgpArmor(raw)
        : "";
}

function parseSqvSignerFingerprints(stdout: string): string[] {
    const matches: string[] = [];
    for (const line of stdout.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) {
            continue;
        }
        const token = trimmed.split(/\s+/)[0]?.toLowerCase() ?? "";
        if (/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(token)) {
            matches.push(token);
        }
    }
    return matches;
}

function normalizeCleartextLf(bytes: Uint8Array): string {
    return Buffer.from(bytes)
        .toString("utf8")
        .replace(/\r\n/g, "\n")
        .replace(/\n+$/, "");
}

export type SqvVerificationResult = {
    valid: boolean;
    matchedCertificateFingerprint: string | null;
    reason?: string;
};

async function withSqvSandbox<T>(
    certificates: Array<{ keyId: string; binaryBase64: string }>,
    run: (ctx: {
        dir: string;
        keyringPath: string;
        policyPath: string;
        fingerprintToCertKeyId: Map<string, string>;
    }) => Promise<T>,
): Promise<T> {
    const dir = await mkdtemp(join(tmpdir(), "apiv3-sqv-"));
    await chmod(dir, 0o700);
    try {
        const keyringChunks: Buffer[] = [];
        const fingerprintToCertKeyId = new Map<string, string>();
        for (const cert of certificates) {
            const bytes = Buffer.from(cert.binaryBase64, "base64");
            const inspected = inspectOpenPgpPublicKey(bytes);
            keyringChunks.push(bytes);
            for (const fp of inspected.allFingerprints) {
                fingerprintToCertKeyId.set(fp.toLowerCase(), cert.keyId.toLowerCase());
            }
        }
        const keyringPath = join(dir, "keyring.pgp");
        const policyPath = join(dir, "crypto-policy.toml");
        await writeFile(keyringPath, Buffer.concat(keyringChunks), { mode: 0o600 });
        await writeFile(policyPath, SEQUOIA_CRYPTO_POLICY_TOML, { mode: 0o600 });
        return await run({ dir, keyringPath, policyPath, fingerprintToCertKeyId });
    } finally {
        await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
}

export async function verifyDetachedOpenPgpSignature(input: {
    dataBytes: Uint8Array;
    signatureBytes: Uint8Array;
    certificates: Array<{ keyId: string; binaryBase64: string }>;
    now?: Date;
}): Promise<SqvVerificationResult> {
    if (input.certificates.length === 0) {
        return { valid: false, matchedCertificateFingerprint: null, reason: "NO_ACTIVE_KEYS" };
    }
    const sqvPath = getEnv().SQV_PATH;
    return withSqvSandbox(
        input.certificates,
        async ({ dir, keyringPath, policyPath, fingerprintToCertKeyId }) => {
            const dataPath = join(dir, "data.bin");
            const sigPath = join(dir, "data.sig");
            await writeFile(dataPath, input.dataBytes, { mode: 0o600 });
            await writeFile(sigPath, input.signatureBytes, { mode: 0o600 });

            try {
                const args = [
                    "--keyring",
                    keyringPath,
                ];
                if (input.now) {
                    args.push("--not-after", input.now.toISOString());
                }
                args.push("--signature-file", sigPath, dataPath);

                const { stdout } = await execFileAsync(sqvPath, args, {
                    timeout: 10_000,
                    maxBuffer: 1024 * 1024,
                    env: {
                        PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
                        HOME: dir,
                        TMPDIR: dir,
                        LANG: "C.UTF-8",
                        NODE_ENV: process.env.NODE_ENV ?? "production",
                        SEQUOIA_CRYPTO_POLICY: policyPath,
                    },
                });
                const signers = parseSqvSignerFingerprints(stdout);
                for (const fp of signers) {
                    const certKeyId = fingerprintToCertKeyId.get(fp);
                    if (certKeyId) {
                        return { valid: true, matchedCertificateFingerprint: certKeyId };
                    }
                }
                return {
                    valid: false,
                    matchedCertificateFingerprint: null,
                    reason: "SIGNER_NOT_IN_KEYRING",
                };
            } catch (error) {
                const message = error instanceof Error
                    ? error.message
                    : String(error);
                return {
                    valid: false,
                    matchedCertificateFingerprint: null,
                    reason: message,
                };
            }
        },
    );
}

export async function verifyClearsignedInRelease(input: {
    expectedReleaseBytes: Uint8Array;
    inReleaseBytes: Uint8Array;
    certificates: Array<{ keyId: string; binaryBase64: string }>;
    now?: Date;
}): Promise<SqvVerificationResult> {
    if (input.certificates.length === 0) {
        return { valid: false, matchedCertificateFingerprint: null, reason: "NO_ACTIVE_KEYS" };
    }
    const sqvPath = getEnv().SQV_PATH;
    return withSqvSandbox(
        input.certificates,
        async ({ dir, keyringPath, policyPath, fingerprintToCertKeyId }) => {
            const inReleasePath = join(dir, "InRelease");
            const extractedPath = join(dir, "extracted.txt");
            await writeFile(inReleasePath, input.inReleaseBytes, { mode: 0o600 });

            try {
                const args = [
                    "--cleartext",
                    "--keyring",
                    keyringPath,
                    "--output",
                    extractedPath,
                ];
                if (input.now) {
                    args.push("--not-after", input.now.toISOString());
                }
                args.push(inReleasePath);

                const { stdout } = await execFileAsync(sqvPath, args, {
                    timeout: 10_000,
                    maxBuffer: 1024 * 1024,
                    env: {
                        PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
                        HOME: dir,
                        TMPDIR: dir,
                        LANG: "C.UTF-8",
                        NODE_ENV: process.env.NODE_ENV ?? "production",
                        SEQUOIA_CRYPTO_POLICY: policyPath,
                    },
                });
                const signers = parseSqvSignerFingerprints(stdout);
                let matchedCertKeyId: string | null = null;
                for (const fp of signers) {
                    const certKeyId = fingerprintToCertKeyId.get(fp);
                    if (certKeyId) {
                        matchedCertKeyId = certKeyId;
                        break;
                    }
                }
                if (!matchedCertKeyId) {
                    return {
                        valid: false,
                        matchedCertificateFingerprint: null,
                        reason: "SIGNER_NOT_IN_KEYRING",
                    };
                }

                const extractedBytes = await readFile(extractedPath);
                const expectedNorm = normalizeCleartextLf(input.expectedReleaseBytes);
                const actualNorm = normalizeCleartextLf(extractedBytes);
                const expectedHash = createHash("sha256").update(expectedNorm).digest("hex");
                const actualHash = createHash("sha256").update(actualNorm).digest("hex");
                if (expectedHash !== actualHash) {
                    return {
                        valid: false,
                        matchedCertificateFingerprint: null,
                        reason: "CLEARTEXT_BODY_MISMATCH",
                    };
                }

                return { valid: true, matchedCertificateFingerprint: matchedCertKeyId };
            } catch (error) {
                const message = error instanceof Error
                    ? error.message
                    : String(error);
                return {
                    valid: false,
                    matchedCertificateFingerprint: null,
                    reason: message,
                };
            }
        },
    );
}
