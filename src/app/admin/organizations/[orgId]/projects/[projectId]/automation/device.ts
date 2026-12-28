import type { Approval, AutomationSettings } from "@/modules/automation/protocol";
import type { TargetDto } from "@/modules/projects/schemas";

export type Scope = Pick<Approval, "orgId" | "projectId" | "project">;
export type Draft = Pick<Approval, "version" | "changes"> & {
    versionCode?: number;
    translations?: Record<string, string>;
    draftRevision?: number;
    id?: string;
    commit?: string;
};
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

export function matchesProposal(
    approval: string,
    scope: Scope,
    channelId: string,
    channel: string,
    settings: AutomationSettings,
    targets: TargetDto[],
    draft: Draft,
) {
    if (!settings.enabled || settings.schedule) {
        return false;
    }
    const selected = targets
        .filter((target) => settings.targetIds.includes(target.id) && target.delivery === "direct")
        .sort((a, b) => a.id.localeCompare(b.id));
    if (selected.length !== settings.targetIds.length || !selected.length) {
        return false;
    }
    let proposal: Approval;
    try {
        proposal = JSON.parse(approval);
    } catch {
        return false;
    }
    if (!proposal) {
        return false;
    }
    const { id, commit, versionCode, macBuildNumber, issuedAt, expiresAt } = proposal;
    if (
        settings.sparkle
            ? !Number.isSafeInteger(macBuildNumber)
              || !macBuildNumber
              || macBuildNumber < 1
              || macBuildNumber > 2147483647
            : macBuildNumber !== undefined
    ) {
        return false;
    }
    const now = Date.now();
    const time = Date.parse(issuedAt);
    if (
        typeof id !== "string"
        || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)
        || typeof commit !== "string"
        || !/^[a-f0-9]{40}$/.test(commit)
        || !Number.isInteger(versionCode)
        || versionCode < 1
        || versionCode > 2147483647
        || typeof issuedAt !== "string"
        || typeof expiresAt !== "string"
        || time > now + 30000
        || time < now - 300000
        || Date.parse(expiresAt) !== time + 7200000
    ) {
        return false;
    }
    if ((draft.id && draft.id !== id) || (draft.commit && draft.commit !== commit)) {
        return false;
    }
    const expected: Approval = {
        id,
        orgId: scope.orgId,
        projectId: scope.projectId,
        project: scope.project,
        channelId,
        channel,
        repositoryId: settings.repositoryId,
        repository: settings.repository,
        ref: settings.ref,
        workflow: settings.workflow,
        commit,
        version: draft.version,
        versionCode: draft.versionCode ?? versionCode,
        changes: draft.changes,
        policyVersion: settings.policyVersion,
        epoch: settings.epoch,
        mode: "manual",
        publishGithub: !!settings.github,
        targets: selected.map(({ platform, arch, packageFormat }) => ({
            platform,
            arch,
            packageFormat,
        })),
        repositories: settings.repositories,
        sparkle: settings.sparkle,
        mirrors: settings.mirrors,
        translations: draft.translations,
        draftRevision: draft.draftRevision,
        macBuildNumber,
        issuedAt,
        expiresAt,
    };
    return JSON.stringify(expected) === approval;
}

export async function signProposal(deviceId: string, approval: string, authorized: string[]) {
    const pair = await storedPair(deviceId);
    if (!pair || pair.privateKey.extractable) {
        throw new Error();
    }
    const approvalKey = base64(await crypto.subtle.exportKey("spki", pair.publicKey));
    if (!authorized.includes(approvalKey)) {
        throw new Error();
    }
    const signature = await crypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        pair.privateKey,
        new TextEncoder().encode(approval),
    );
    return { approval, approvalKey, approvalSig: base64(signature) };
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
