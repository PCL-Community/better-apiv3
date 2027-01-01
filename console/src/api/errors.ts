import type { Schema } from "./contract";

export type ApiProblem = Schema["Problem"];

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
