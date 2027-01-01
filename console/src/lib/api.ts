import type { PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/browser";
import type { AuthenticationResponseJSON } from "@simplewebauthn/browser";
import type messages from "../../messages/zh-CN.json";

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

export type ApiProblem = {
    type: string;
    title: string;
    status: number;
    detail?: string;
    instance?: string;
    code: string;
    requestId?: string;
    errors?: Array<{ path: string; message: string }>;
};

export class ApiClientError extends Error {
    constructor(
        readonly status: number,
        readonly code: string,
        message: string,
        readonly requestId?: string,
        readonly problem?: ApiProblem,
    ) {
        super(message);
        this.name = "ApiClientError";
    }
}

export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
    const deadline = new AbortController();
    const signal = init.signal ? AbortSignal.any([init.signal, deadline.signal]) : deadline.signal;
    const timer = setTimeout(() => deadline.abort(), 30_000);

    try {
        return await requestJson<T>(path, { ...init, signal });
    } catch (error) {
        if (signal.aborted && signal.reason === deadline.signal.reason) {
            throw new ApiClientError(408, "REQUEST_TIMEOUT", "Request timed out");
        }

        throw error;
    } finally {
        clearTimeout(timer);
    }
}

async function requestJson<T>(path: string, init: RequestInit): Promise<T> {
    const headers = new Headers(init.headers);

    if (init.body !== undefined && !headers.has("content-type")) {
        headers.set("content-type", "application/json");
    }

    const response = await fetch(path, {
        credentials: "same-origin",
        ...init,
        headers,
        cache: "no-store",
        mode: "same-origin",
        redirect: "error",
    });

    if (response.status === 401 && location.pathname !== "/login") {
        location.replace(
            `/login?${new URLSearchParams({ destination: location.pathname + location.search })}`,
        );
    }

    if (!response.ok) {
        let problem: ApiProblem | undefined;
        try {
            problem = (await response.json()) as ApiProblem;
        } catch {
            init.signal?.throwIfAborted();
            problem = undefined;
        }

        throw new ApiClientError(
            response.status,
            problem?.code ?? "REQUEST_FAILED",
            problem?.detail ?? problem?.title ?? `HTTP ${response.status}`,
            problem?.requestId,
            problem,
        );
    }

    if (response.status === 204) {
        return undefined as T;
    }

    return (await response.json()) as T;
}

export function post<T>(path: string, payload: unknown, signal?: AbortSignal) {
    return apiFetch<T>(path, { method: "POST", body: JSON.stringify(payload), signal });
}

export function securityChannel() {
    try {
        return new BroadcastChannel("apiv3:security");
    } catch {
        return undefined;
    }
}

export function notifySecurityChange() {
    const channel = securityChannel();
    channel?.postMessage("refresh");
    channel?.close();
}

type Step<T> =
    | ({ status: "ready" } & T)
    | {
          status: "confirm";
          options: { publicKey: PublicKeyCredentialRequestOptionsJSON };
          sudoTimeoutMinutes?: number;
      };

export async function confirmAction<T = void>(
    path: string,
    payload: object,
    prompt: Confirmation,
    signal = actionSignal(),
): Promise<T> {
    signal.throwIfAborted();
    const submitted = structuredClone(payload);
    const first = await post<Step<T>>(path, submitted);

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
    const next = await post<Step<T>>(path, { ...submitted, proof }).finally(notifySecurityChange);

    if (next.status !== "ready") {
        throw new ApiClientError(409, "CHALLENGE_CHANGED", "Confirmation expired");
    }

    signal.throwIfAborted();
    return next;
}

let requests = new Map<string, Promise<unknown>>();
let lifecycle = new AbortController();
let displayed = lifecycle.signal;

export function activatePage(signal: AbortSignal) {
    displayed = signal;
}

export function actionSignal() {
    displayed.throwIfAborted();
    return displayed;
}

export function startLoad() {
    lifecycle.abort();
    lifecycle = new AbortController();
    requests = new Map();

    return lifecycle.signal;
}

export function read<T>(path: string): Promise<T> {
    let result = requests.get(path);

    if (!result) {
        result = apiFetch(path, { signal: lifecycle.signal });
        requests.set(path, result);
    }

    return result as Promise<T>;
}
