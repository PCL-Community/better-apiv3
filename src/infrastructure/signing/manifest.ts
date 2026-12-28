import { constants, createHash, createPublicKey, type KeyObject, sign, verify } from "node:crypto";

export const SIGNATURE_DOMAINS = {
    manifest: Buffer.from("apiv3-manifest-v1"),
    sparkle: Buffer.from("apiv3-sparkle-v1"),
} as const;
export type SignatureDomain = keyof typeof SIGNATURE_DOMAINS;

export const MANIFEST_SIGNATURE_CONTEXT = SIGNATURE_DOMAINS.manifest;
export const MANIFEST_SCHEMES = ["ml-dsa-87", "rsa-4096"] as const;
export type ManifestScheme = (typeof MANIFEST_SCHEMES)[number];

export type ParsedPublicKey = {
    publicKey: KeyObject;
    keyId: string;
    derBase64: string;
};

function isPem(value: string): boolean {
    return value.includes("BEGIN PUBLIC KEY") || value.includes("BEGIN RSA PUBLIC KEY");
}

function rsaPayloadForDomain(bytes: Uint8Array, domain: SignatureDomain): Uint8Array {
    if (domain === "manifest") {
        return bytes;
    }
    const prefix = Buffer.concat([SIGNATURE_DOMAINS[domain], Buffer.from([0])]);
    return Buffer.concat([prefix, bytes]);
}

export function parseSigningPublicKey(input: string, scheme: ManifestScheme): ParsedPublicKey {
    const trimmed = input.trim();
    if (!trimmed) {
        throw new Error("公钥为空");
    }
    let key: KeyObject;
    try {
        key = isPem(trimmed)
            ? createPublicKey(trimmed)
            : createPublicKey({
                  key: Buffer.from(trimmed, "base64"),
                  format: "der",
                  type: "spki",
              });
    } catch {
        throw new Error("无法解析公钥，请使用 PEM 或 base64 SPKI DER");
    }

    if (scheme === "ml-dsa-87" && key.asymmetricKeyType !== "ml-dsa-87") {
        throw new Error("公钥不是 ML-DSA-87");
    }
    if (scheme === "rsa-4096") {
        if (key.asymmetricKeyType !== "rsa") {
            throw new Error("公钥不是 RSA");
        }
        if (key.asymmetricKeyDetails?.modulusLength !== 4096) {
            throw new Error("RSA 公钥必须是 4096 位");
        }
    }

    const der = key.export({ type: "spki", format: "der" });
    return {
        publicKey: key,
        keyId: createHash("sha256").update(der).digest("hex"),
        derBase64: der.toString("base64"),
    };
}

export function publicKeyFromDer(publicKeyDer: string): KeyObject {
    return createPublicKey({
        key: Buffer.from(publicKeyDer, "base64"),
        format: "der",
        type: "spki",
    });
}

export function verifyManifestSignature(input: {
    bytes: Uint8Array;
    scheme: ManifestScheme;
    publicKeyDer: string;
    signatureBase64: string;
    domain?: SignatureDomain;
}): boolean {
    const domain = input.domain ?? "manifest";
    try {
        const key = publicKeyFromDer(input.publicKeyDer);
        const signature = Buffer.from(input.signatureBase64, "base64");
        if (input.scheme === "ml-dsa-87") {
            return verify(
                null,
                input.bytes,
                { key, context: SIGNATURE_DOMAINS[domain] },
                signature,
            );
        }
        return verify(
            "sha512",
            rsaPayloadForDomain(input.bytes, domain),
            {
                key,
                padding: constants.RSA_PKCS1_PSS_PADDING,
                saltLength: 64,
            },
            signature,
        );
    } catch {
        return false;
    }
}

export function signManifest(input: {
    bytes: Uint8Array;
    scheme: ManifestScheme;
    privateKey: KeyObject;
    domain?: SignatureDomain;
}): Buffer {
    const domain = input.domain ?? "manifest";
    if (input.scheme === "ml-dsa-87") {
        return sign(null, input.bytes, {
            key: input.privateKey,
            context: SIGNATURE_DOMAINS[domain],
        });
    }
    return sign("sha512", rsaPayloadForDomain(input.bytes, domain), {
        key: input.privateKey,
        padding: constants.RSA_PKCS1_PSS_PADDING,
        saltLength: 64,
    });
}
