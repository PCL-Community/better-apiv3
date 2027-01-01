import type {
    AuthenticationResponseJSON,
    PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";

type ApiProblem = {
    type?: string;
    title?: string;
    status?: number;
    detail?: string;
    instance?: string;
    code?: string;
    requestId?: string;
};

export class ApiClientError extends Error {
    readonly status: number;
    readonly code: string;
    readonly requestId?: string;
    readonly problem?: ApiProblem;

    constructor(
        status: number,
        code: string,
        message: string,
        requestId?: string,
        problem?: ApiProblem,
    ) {
        super(message);
        this.name = "ApiClientError";
        this.status = status;
        this.code = code;
        this.requestId = requestId;
        this.problem = problem;
    }
}

export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
    const deadline = new AbortController();
    const signal = init.signal ? AbortSignal.any([init.signal, deadline.signal]) : deadline.signal;
    const timer = setTimeout(() => deadline.abort(), 30_000);

    try {
        const headers = new Headers(init.headers);
        if (init.body !== undefined && !headers.has("content-type")) {
            headers.set("content-type", "application/json");
        }

        const response = await fetch(path, {
            credentials: "same-origin",
            cache: "no-store",
            mode: "same-origin",
            redirect: "error",
            ...init,
            headers,
            signal,
        });

        if (response.status === 401 && location.pathname !== "/login") {
            const destination = location.pathname + location.search;
            location.replace(`/login?${new URLSearchParams({ destination })}`);
            throw new ApiClientError(401, "UNAUTHORIZED", "Unauthorized");
        }

        if (!response.ok) {
            let problem: ApiProblem | undefined;
            try {
                problem = (await response.json()) as ApiProblem;
            } catch {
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
    } catch (error) {
        if (error instanceof Error && error.name === "AbortError" && deadline.signal.aborted) {
            throw new ApiClientError(408, "REQUEST_TIMEOUT", "Request timed out");
        }
        throw error;
    } finally {
        clearTimeout(timer);
    }
}

export function post<T>(path: string, payload: unknown): Promise<T> {
    return apiFetch<T>(path, { method: "POST", body: JSON.stringify(payload) });
}

export type ConfirmationRequest = {
    action: string;
    labels: string[];
    changes: Array<{ field: string; before?: string; after?: string }>;
    options: PublicKeyCredentialRequestOptionsJSON;
};

type ConfirmHandler = (request: ConfirmationRequest) => Promise<AuthenticationResponseJSON>;

let confirmHandler: ConfirmHandler | undefined;

export function onConfirmation(callback: ConfirmHandler) {
    confirmHandler = callback;
    return () => {
        if (confirmHandler === callback) {
            confirmHandler = undefined;
        }
    };
}

type Step<T> =
    | ({ status: "ready" } & T)
    | { status: "confirm"; options: { publicKey: PublicKeyCredentialRequestOptionsJSON } };

export async function confirmAction<T>(
    path: string,
    payload: object,
    prompt: {
        action: string;
        labels?: string[];
        changes?: Array<{ field: string; before?: string; after?: string }>;
    },
): Promise<T> {
    const first = await post<Step<T>>(path, payload);
    if (first.status === "ready") {
        return first;
    }
    if (!confirmHandler) {
        throw new ApiClientError(428, "CONFIRM_CANCELLED", "Confirmation cancelled");
    }
    const proof = await confirmHandler({
        action: prompt.action,
        labels: prompt.labels ?? [],
        changes: prompt.changes ?? [],
        options: first.options.publicKey,
    });
    const next = await post<Step<T>>(path, { ...payload, proof });
    if (next.status !== "ready") {
        throw new ApiClientError(409, "CHALLENGE_CHANGED", "Confirmation expired");
    }
    return next;
}
