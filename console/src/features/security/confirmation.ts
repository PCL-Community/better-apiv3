import type messages from "../../../messages/zh-CN.json";
import type {
    AuthenticationResponseJSON,
    PublicKeyCredentialCreationOptionsJSON,
    PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";

import { post } from "@/api/client";
import type { Payload, ResultOf } from "@/api/contract";
import { ApiClientError } from "@/api/errors";
import { actionSignal, notifySecurityChange } from "@/app/session-events";

export type ConfirmationChange = {
    field: keyof typeof messages.Security.fields;
    before?: string;
    after?: string;
};

type Confirmation = {
    action: keyof typeof messages.Security.actions;
    labels?: string[];
    changes?: ConfirmationChange[];
};

export type ConfirmationRequest = Required<Confirmation> & {
    options: PublicKeyCredentialRequestOptionsJSON;
    sudoTimeoutMinutes?: number;
    signal: AbortSignal;
};

type Confirm = (request: ConfirmationRequest) => Promise<AuthenticationResponseJSON>;

let confirm: Confirm | undefined;

export function onConfirmation(callback: Confirm) {
    confirm = callback;

    return () => {
        if (confirm === callback) {
            confirm = undefined;
        }
    };
}

type Action =
    | "changeAccess"
    | "changePlan"
    | "editDistribution"
    | "editMirror"
    | "editReleaseSettings"
    | "publish"
    | "register"
    | "removePasskey";

type Ready<K extends Action> = K extends "register"
    ? { status: "ready"; options: { publicKey: PublicKeyCredentialCreationOptionsJSON } }
    : Extract<ResultOf<K>, { status: "ready" }>;

type Challenge = Extract<ResultOf<"changeAccess">, { status: "confirm" }> & {
    options: { publicKey: PublicKeyCredentialRequestOptionsJSON };
};

export async function confirmAction<K extends Action>(
    path: string,
    payload: Payload<K> & object,
    prompt: Confirmation,
    signal = actionSignal(),
): Promise<Ready<K>> {
    signal.throwIfAborted();
    const submitted = structuredClone(payload);
    const first = await post<Ready<K> | Challenge>(path, submitted);

    if (first.status === "ready") {
        if (prompt.action === "members" || prompt.action === "rules") {
            notifySecurityChange();
        }

        signal.throwIfAborted();
        return first;
    }

    if (!confirm || signal.aborted) {
        throw new ApiClientError(428, "CONFIRM_CANCELLED", "Confirmation cancelled");
    }

    const proof = await confirm({
        signal,
        action: prompt.action,
        labels: prompt.labels ?? [],
        changes: prompt.changes ?? [],
        options: first.options.publicKey,
        sudoTimeoutMinutes: first.sudoTimeoutMinutes,
    });

    signal.throwIfAborted();
    const next = await post<Ready<K> | Challenge>(path, { ...submitted, proof }).finally(
        notifySecurityChange,
    );

    if (next.status !== "ready") {
        throw new ApiClientError(409, "CHALLENGE_CHANGED", "Confirmation expired");
    }

    signal.throwIfAborted();
    return next;
}
