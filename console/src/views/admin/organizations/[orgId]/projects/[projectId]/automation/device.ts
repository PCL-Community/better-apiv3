import type { AutomationSettings } from "@/client/types";
import type { Approval, Channel, Settings, Draft } from "@/client/release-model";
import { ApiClientError } from "@/lib/api";

type Scope = Pick<Approval, "orgId" | "projectId" | "project">;

const ecdsa = { name: "ECDSA", namedCurve: "P-256" };

function base64(bytes: ArrayBuffer) {
    return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

async function storedPair(id: string, create = false) {
    const candidate = create
        ? await crypto.subtle.generateKey(ecdsa, false, ["sign", "verify"])
        : null;
    return new Promise<CryptoKeyPair | null>((resolve, reject) => {
        const request = indexedDB.open("apiv3-release-devices", 1);
        request.onupgradeneeded = () => request.result.createObjectStore("devices");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
            const db = request.result;
            const transaction = db.transaction("devices", create ? "readwrite" : "readonly");
            const store = transaction.objectStore("devices");
            const lookup = store.get(id);
            lookup.onsuccess = () => {
                if (!lookup.result && candidate) {
                    store.add(candidate, id);
                }
            };
            transaction.oncomplete = () => resolve(lookup.result ?? candidate);
            transaction.onabort = () => reject(transaction.error);
            db.close();
        };
    });
}

export async function getDeviceKey(id: string, create = false) {
    const pair = await storedPair(id, create);
    return pair ? base64(await crypto.subtle.exportKey("spki", pair.publicKey)) : "";
}

export async function fingerprint(spki: string) {
    const bytes = Uint8Array.from(atob(spki), (c) => c.charCodeAt(0));
    const digest = await crypto.subtle.digest("SHA-256", bytes);

    return Array.from(new Uint8Array(digest), (x) => x.toString(16).padStart(2, "0")).join("");
}

function same(left: unknown, right: unknown): boolean {
    if (left === right) {
        return true;
    }

    if (
        !left
        || !right
        || typeof left !== "object"
        || typeof right !== "object"
        || Array.isArray(left) !== Array.isArray(right)
    ) {
        return false;
    }

    return (
        Object.keys(left).length === Object.keys(right).length
        && Object.entries(left).every(
            ([k, v]) => Object.hasOwn(right, k) && same(v, (right as Record<string, unknown>)[k]),
        )
    );
}

export function matchesApproval(
    a: Approval,
    scope: Scope,
    defaultLocale: string,
    settings: Settings,
    c: Channel,
    d: Draft,
    commit: string,
) {
    const src = settings.source;
    const p = c.policy;
    const now = Date.now();

    return (
        !!src
        && !!p?.enabled
        && !p.schedule
        && !!p.targets.length
        && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(a.id)
        && a.orgId === scope.orgId
        && a.organization === settings.organization
        && a.projectId === scope.projectId
        && a.project === scope.project
        && a.channelId === c.id
        && a.channel === c.slug
        && a.channelId === d.channelId
        && a.repositoryId === src.repositoryId
        && a.repository === src.repository
        && a.branch === src.branch
        && a.workflow === src.descriptor.build.workflow
        && a.commit === commit
        && /^[a-f0-9]{40}$/.test(commit)
        && a.version === d.version
        && a.versionCode
            === (d.versionCode ?? Math.max(src.baseline.code, settings.counters.manual) + 1)
        && a.draftRevision === d.revision
        && a.macBuildNumber
            === (p.sparkle ? Math.max(10000, settings.counters.mac, src.baseline.code) + 1 : null)
        && a.baselineRelease === null
        && same(a.translations, d.translations)
        && a.changes === d.translations[defaultLocale]
        && same(a.snapshot, {
            source: src,
            policy: p,
            delivery: c.delivery,
            sourceRevision: settings.sourceRevision,
            policyRevision: c.revision,
            settingsRevision: settings.revision,
        })
        && Math.abs(Date.parse(a.issuedAt) - now) <= 600000
        && Date.parse(a.expiresAt) > now
        && Date.parse(a.expiresAt) - Date.parse(a.issuedAt) === 7200000
    );
}

export async function authorize(
    body: string,
    scope: Scope,
    defaultLocale: string,
    deviceId: string,
    settings: Settings,
    c: Channel,
    d: Draft,
    commit: string,
) {
    const a: Approval = JSON.parse(body);

    if (!matchesApproval(a, scope, defaultLocale, settings, c, d, commit)) {
        throw new ApiClientError(409, "DRAFT_STALE", "Publication details have changed");
    }

    const pair = await storedPair(deviceId);

    if (!pair || pair.privateKey.extractable) {
        throw new ApiClientError(403, "APPROVER_UNKNOWN", "Device not authorized");
    }

    const hash = await fingerprint(base64(await crypto.subtle.exportKey("spki", pair.publicKey)));
    const device = settings.devices.find(
        (v) => v.own && v.fingerprint === hash && v.channels.includes(c.id),
    );

    if (!device) {
        throw new ApiClientError(403, "APPROVER_UNKNOWN", "Device not authorized");
    }

    const signature = await crypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        pair.privateKey,
        new TextEncoder().encode(body),
    );

    return { proposal: a.id, device: device.id, signature: base64(signature) };
}

export async function validateApprovers(keys: string[]) {
    await Promise.all(
        keys.map((key) =>
            crypto.subtle.importKey(
                "spki",
                Uint8Array.from(atob(key), (c) => c.charCodeAt(0)),
                ecdsa,
                false,
                ["verify"],
            ),
        ),
    );
}

export async function signingKey(
    algorithm: AutomationSettings["keys"][number]["algorithm"],
    spkiBase64: string,
) {
    const der = Uint8Array.from(atob(spkiBase64), (c) => c.charCodeAt(0));
    if (base64(der.buffer) !== spkiBase64) {
        throw new Error();
    }
    if (algorithm === "ml-dsa-87") {
        if (
            der.length !== 2614
            || base64(der.slice(0, 22).buffer) !== "MIIKMjALBglghkgBZQMEAxMDggohAA=="
        ) {
            throw new Error();
        }
    } else {
        const key = await crypto.subtle.importKey(
            "spki",
            der,
            { name: "RSA-PSS", hash: "SHA-512" },
            false,
            ["verify"],
        );
        if ((key.algorithm as RsaKeyAlgorithm).modulusLength !== 4096) {
            throw new Error();
        }
    }
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", der));
    const keyid = Array.from(hash, (n) => n.toString(16).padStart(2, "0")).join("");
    return { algorithm, spkiBase64, keyid };
}
