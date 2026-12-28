import { constants, createHash, createPublicKey, verify } from "node:crypto";
import { readFileSync } from "node:fs";

export const HEAD = "application/vnd.apiv3.channel-head.v1+json";
export const POLICY = "application/vnd.apiv3.channel-policy.v1+json";
export const SHA = /^[a-f0-9]{64}$/;
export const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
export const slug = (value) => typeof value === "string" && /^[a-z0-9][a-z0-9-]{0,62}$/.test(value);
export const SCOPE = ["orgId", "projectId", "project", "channelId", "channel"];
export const SERIES = [...SCOPE, "epoch", "policyVersion"];

export class Rejected extends Error {}

export function requireThat(ok, reason) {
    if (!ok) {
        throw new Rejected(reason);
    }
}

export function exact(value, fields) {
    requireThat(
        value
            && typeof value === "object"
            && !Array.isArray(value)
            && Object.keys(value).length === fields.length
            && fields.every((key) => Object.hasOwn(value, key)),
        "unexpected object fields",
    );
}

export function match(left, right, fields) {
    for (const field of fields) {
        requireThat(
            Object.hasOwn(left, field) && left[field] === right[field],
            `mismatched ${field}`,
        );
    }
}

export function integer(value, maximum = Number.MAX_SAFE_INTEGER) {
    return Number.isSafeInteger(value) && value > 0 && value <= maximum;
}

export function timestamp(value) {
    requireThat(
        typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value),
        "invalid timestamp",
    );
    const ms = Date.parse(value);
    requireThat(
        Number.isFinite(ms)
            && new Date(ms).toISOString()
                === (value.includes(".") ? value : `${value.slice(0, -1)}.000Z`),
        "invalid date",
    );
    return ms;
}

export function decode(text, encoding = "base64url", max = 4 * 1024 * 1024) {
    requireThat(
        typeof text === "string" && text.length > 0 && text.length <= Math.ceil(max / 3) * 4,
        "invalid encoded length",
    );
    const bytes = Buffer.from(text, encoding);
    requireThat(bytes.length <= max && bytes.toString(encoding) === text, "invalid byte encoding");
    return bytes;
}

export function sha256(bytes) {
    return createHash("sha256").update(bytes).digest("hex");
}

export function json(bytes) {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    const value = JSON.parse(text);
    // JSON.parse discards repeated names. Compare decoded spelling, including escapes.
    const objects = [];
    for (const token of text.matchAll(/"(?:[^"\\]|\\.)*"(\s*:)?|[{}\[\]]/g)) {
        const first = token[0][0];
        if (first === "[" || first === "{") {
            requireThat(objects.length < 32, "JSON nesting limit");
            objects.push(new Set());
        } else if (first === "]" || first === "}") {
            objects.pop();
        } else if (token[1]) {
            const name = JSON.parse(token[0].slice(0, -token[1].length));
            const keys = objects.at(-1);
            requireThat(!keys.has(name), "duplicate JSON field");
            keys.add(name);
        }
    }
    return value;
}

export function load(path) {
    return json(readFileSync(path));
}

export function pae(type, bytes) {
    const message = Buffer.concat([
        Buffer.from(`DSSEv1 ${Buffer.byteLength(type)} ${type} ${bytes.length} `),
        bytes,
    ]);
    requireThat(message.length <= (type === POLICY ? 1024 * 1024 : 2048), "DSSE message too large");
    return message;
}

export function publicKey(spkiBase64) {
    const der = decode(spkiBase64, "base64", 8192);
    const key = createPublicKey({ type: "spki", format: "der", key: der });
    requireThat(key.export({ type: "spki", format: "der" }).equals(der), "noncanonical SPKI");
    return key;
}

export function inspectKey(record) {
    exact(record, ["algorithm", "keyid", "spkiBase64"]);
    const key = publicKey(record.spkiBase64);
    requireThat(sha256(Buffer.from(record.spkiBase64, "base64")) === record.keyid, "wrong key ID");
    requireThat(
        (record.algorithm === "ml-dsa-87" && key.asymmetricKeyType === "ml-dsa-87")
            || (record.algorithm === "rsa-4096-pss-sha512"
                && key.asymmetricKeyType === "rsa"
                && key.asymmetricKeyDetails.modulusLength === 4096),
        "key does not match algorithm",
    );
    return key;
}

export function pair(keys) {
    requireThat(
        Array.isArray(keys) && keys.length === 2 && keys[0].algorithm !== keys[1].algorithm,
        "dual key policy required",
    );
    keys.forEach(inspectKey);
}

export function checkSignature(record, message, signature) {
    exact(signature, ["keyid", "sig"]);
    requireThat(signature.keyid === record.keyid, "wrong signature key");
    const key = inspectKey(record);
    const sig = decode(signature.sig, "base64", 4627);
    const valid =
        record.algorithm === "ml-dsa-87"
            ? verify(null, message, { key, context: Buffer.alloc(0) }, sig)
            : verify(
                  "sha512",
                  message,
                  {
                      key,
                      padding: constants.RSA_PKCS1_PSS_PADDING,
                      saltLength: 64,
                  },
                  sig,
              );
    requireThat(valid, "signature does not verify");
}

export function verifyEnvelope(envelope, type, keys) {
    exact(envelope, ["payloadType", "payload", "signatures"]);
    pair(keys);
    requireThat(
        envelope.payloadType === type
            && Array.isArray(envelope.signatures)
            && envelope.signatures.length === keys.length,
        "wrong envelope type or signature count",
    );
    const bytes = decode(envelope.payload, "base64", 1024 * 1024);
    const message = pae(type, bytes);
    for (const key of keys) {
        checkSignature(
            key,
            message,
            envelope.signatures.find((s) => s.keyid === key.keyid),
        );
    }
    return json(bytes);
}

export function validatePolicies(data, roots, now) {
    const revised = Object.hasOwn(data, "revision");
    exact(data, ["version", "expiresAt", "policies", ...(revised ? ["revision"] : [])]);
    requireThat(!revised || integer(data.revision, 2147483647), "invalid delegation revision");
    pair(roots);
    requireThat(
        data.version === 1
            && timestamp(data.expiresAt) > now
            && Array.isArray(data.policies)
            && data.policies.length > 0,
        "invalid or expired policy",
    );
    const ids = new Set(roots.map((key) => key.keyid));
    const channels = new Set();
    for (const policy of data.policies) {
        exact(policy, [
            ...SERIES,
            "payloadType",
            "keys",
            ...(policy.sparkleKeys ? ["sparkleKeys"] : []),
        ]);
        if (policy.sparkleKeys) {
            const feed = policy.sparkleKeys.map(({ scheme, keyId, spkiBase64 }) => ({
                algorithm: scheme === "rsa-4096" ? "rsa-4096-pss-sha512" : scheme,
                keyid: keyId,
                spkiBase64,
            }));
            pair(feed);
            requireThat(
                feed.every((k) => !ids.has(k.keyid)),
                "feed keys must be separate",
            );
        }
        requireThat(
            [policy.orgId, policy.projectId, policy.channelId].every(
                (id) => typeof id === "string" && UUID.test(id),
            )
                && slug(policy.project)
                && slug(policy.channel)
                && integer(policy.epoch)
                && integer(policy.policyVersion)
                && policy.payloadType === HEAD
                && !channels.has(policy.channelId),
            "invalid channel authorization",
        );
        channels.add(policy.channelId);
        pair(policy.keys);
        for (const key of policy.keys) {
            requireThat(!ids.has(key.keyid), "key reuse across channels or roles");
            ids.add(key.keyid);
        }
    }
}
