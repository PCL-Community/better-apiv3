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
            problem = (
                await response.json()
            ) as ApiProblem;
        } catch {
            problem = undefined;
        }

        throw new ApiClientError(
            response.status,
            problem?.code ?? "REQUEST_FAILED",
            problem?.detail ?? problem?.title ?? `请求失败（${response.status}）`,
            problem?.requestId,
            problem,
        );
    }

    if (response.status === 204) {
        return undefined as T;
    }

    return (
        await response.json()
    ) as T;
}
