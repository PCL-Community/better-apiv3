import type { PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/browser";
import type { sensitiveAction } from "@/modules/security/policy";
import type { describeChange } from "@/modules/security/summary";

export type ConfirmationRequest = {
    options: PublicKeyCredentialRequestOptionsJSON;
    action: NonNullable<ReturnType<typeof sensitiveAction>>;
    labels: string[];
    changes: Awaited<ReturnType<typeof describeChange>>;
};

type Confirm = (request: ConfirmationRequest) => Promise<string>;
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
    try {
        return await timedRequest<T>(path, init);
    } catch (error) {
        if (
            !(error instanceof ApiClientError)
            || error.status !== 428
            || error.code !== "CONFIRM_ACTION"
            || !error.problem
            || !confirm
            || !path.startsWith("/api/v3/")
            || (init.body != null && typeof init.body !== "string")
        ) {
            throw error;
        }
        const headers = new Headers(init.headers);
        init.signal?.throwIfAborted();
        const proof = await confirm(error.problem as ApiProblem & ConfirmationRequest);
        init.signal?.throwIfAborted();
        headers.set("x-apiv3-step-up", proof);
        return timedRequest<T>(path, { ...init, headers, redirect: "error" });
    }
}

async function timedRequest<T>(path: string, init: RequestInit): Promise<T> {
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
    });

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
