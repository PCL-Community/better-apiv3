import { getEnv } from "@/infrastructure/config";
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

const CIPHER_ALGO = "aes-256-gcm";
const PREFIX = "enc:v1:";
const KEY_INFO = "better-apiv3:mirror-credentials:v1";

function deriveSecretKey(): Buffer {
    const env = getEnv();
    const material = env.MIRROR_CREDENTIAL_KEY ?? env.BETTER_AUTH_SECRET;
    return Buffer.from(
        hkdfSync(
            "sha256",
            Buffer.from(material, "utf8"),
            Buffer.alloc(0),
            Buffer.from(KEY_INFO),
            32,
        ),
    );
}

export function encryptSecret(plaintext: string): string {
    const key = deriveSecretKey();
    const iv = randomBytes(12);
    const cipher = createCipheriv(CIPHER_ALGO, key, iv);
    const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${PREFIX}${iv.toString("base64url")}.${tag.toString("base64url")}.${encrypted.toString(
        "base64url",
    )}`;
}

export function decryptSecret(ciphertext: string): string {
    if (!ciphertext.startsWith(PREFIX)) {
        throw new Error("Unsupported secret ciphertext format");
    }
    const payload = ciphertext.slice(PREFIX.length);
    const parts = payload.split(".");
    if (parts.length !== 3) {
        throw new Error("Malformed secret ciphertext");
    }
    const [ivPart, tagPart, dataPart] = parts;
    const iv = Buffer.from(ivPart!, "base64url");
    const tag = Buffer.from(tagPart!, "base64url");
    if (iv.length !== 12 || tag.length !== 16) {
        throw new Error("Invalid secret IV or auth tag length");
    }
    const key = deriveSecretKey();
    const decipher = createDecipheriv(CIPHER_ALGO, key, iv, { authTagLength: 16 });
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([
        decipher.update(Buffer.from(dataPart!, "base64url")),
        decipher.final(),
    ]);
    return decrypted.toString("utf8");
}

export type MirrorCredentials = {
    username: string;
    password: string;
};

export function splitMirrorEndpoint(endpoint: string): {
    sanitizedEndpoint: string;
    credentialsEncrypted: string | null;
    hasCredentials: boolean;
} {
    const parsed = new URL(endpoint);
    const hasCredentials = Boolean(parsed.username || parsed.password);
    let credentialsEncrypted: string | null = null;
    if (hasCredentials) {
        const creds: MirrorCredentials = {
            username: decodeURIComponent(parsed.username),
            password: decodeURIComponent(parsed.password),
        };
        credentialsEncrypted = encryptSecret(JSON.stringify(creds));
        parsed.username = "";
        parsed.password = "";
    }
    // Avoid adding a trailing slash when input had no path
    const sanitized =
        parsed.pathname === "/" && !endpoint.endsWith("/")
            ? parsed.toString().replace(/\/$/, "")
            : parsed.toString();
    return {
        sanitizedEndpoint: sanitized,
        credentialsEncrypted,
        hasCredentials,
    };
}

export function redactEndpointUrl(endpoint: string | null): string | null {
    if (!endpoint) {
        return null;
    }
    try {
        const parsed = new URL(endpoint);
        if (!parsed.username && !parsed.password) {
            return endpoint;
        }
        parsed.username = "";
        parsed.password = "";
        return parsed.pathname === "/" && !endpoint.endsWith("/")
            ? parsed.toString().replace(/\/$/, "")
            : parsed.toString();
    } catch {
        return endpoint.replace(/\/\/[^@/]+@/, "//");
    }
}

export function resolveMirrorCredentials(input: {
    endpoint: string;
    credentialsEncrypted: string | null;
}): MirrorCredentials {
    if (!input.credentialsEncrypted) {
        return { username: "", password: "" };
    }
    const parsed = JSON.parse(
        decryptSecret(input.credentialsEncrypted),
    ) as Partial<MirrorCredentials>;
    return {
        username: parsed.username ?? "",
        password: parsed.password ?? "",
    };
}
