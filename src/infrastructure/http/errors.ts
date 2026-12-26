import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { ZodError } from "zod";

import { getLogger } from "./logger";

export class ApiError extends Error {
    constructor(
        readonly status: number,
        readonly code: string,
        message: string,
        readonly extensions?: Record<string, unknown>,
        readonly headers?: Record<string, string>,
    ) {
        super(message);
        this.name = "ApiError";
    }

    static badRequest(code: string, message: string, extensions?: Record<string, unknown>) {
        return new ApiError(400, code, message, extensions);
    }

    static unauthorized(message = "登录状态无效或已过期") {
        return new ApiError(401, "UNAUTHENTICATED", message);
    }

    static forbidden(code = "FORBIDDEN", message = "没有执行该操作的权限") {
        return new ApiError(403, code, message);
    }

    static notFound(code = "NOT_FOUND", message = "资源不存在") {
        return new ApiError(404, code, message);
    }

    static conflict(code: string, message: string) {
        return new ApiError(409, code, message);
    }

    static tooManyRequests(message = "请求过于频繁，请稍后重试", retryAfterSeconds = 60) {
        return new ApiError(
            429,
            "RATE_LIMITED",
            message,
            { retryAfter: retryAfterSeconds },
            { "retry-after": String(Math.max(1, Math.ceil(retryAfterSeconds))) },
        );
    }

    static unavailable(code: string, message: string) {
        return new ApiError(503, code, message);
    }
}

const statusTitles: Record<number, string> = {
    400: "请求参数不合法",
    401: "未登录",
    403: "禁止访问",
    404: "资源不存在",
    409: "状态冲突",
    412: "前置条件失败",
    413: "请求体过大",
    428: "缺少前置条件",
    429: "请求过于频繁",
    500: "服务器内部错误",
    503: "服务暂时不可用",
};

export type ProblemDetails = {
    type: string;
    title: string;
    status: number;
    detail?: string;
    instance?: string;
    code: string;
    requestId?: string;
    errors?: Array<{ path: string; message: string }>;
    [key: string]: unknown;
};

function normalizeError(error: unknown): ApiError {
    if (error instanceof ApiError) {
        return error;
    }
    if (error instanceof HTTPException) {
        return new ApiError(error.status, `HTTP_${error.status}`, error.message);
    }
    if (error instanceof ZodError) {
        return ApiError.badRequest("VALIDATION_ERROR", "请求参数不合法", {
            errors: error.issues.map((issue) => (
                {
                    path: issue.path.join("."),
                    message: issue.message,
                }
            )),
        });
    }
    return new ApiError(500, "INTERNAL_ERROR", "服务器内部错误");
}

export function problemResponse(c: Context, error: unknown): Response {
    const apiError = normalizeError(error);
    const requestId = c.get("requestId") as string | undefined;
    const instance = new URL(c.req.url).pathname;

    if (apiError.status >= 500) {
        getLogger().error({ err: error, requestId, path: instance }, "unhandled request error");
    }

    const problem: ProblemDetails = {
        type: "about:blank",
        title: statusTitles[apiError.status] ?? "请求失败",
        status: apiError.status,
        detail: apiError.message,
        instance,
        code: apiError.code,
        ...(
            requestId
                ? { requestId }
                : {}
        ),
        ...apiError.extensions,
    };

    return c.json(problem, apiError.status as 400, {
        "content-type": "application/problem+json; charset=utf-8",
        "cache-control": "no-store",
        ...(
            apiError.headers ?? {}
        ),
    });
}

export function validationHook(
    result: { success: boolean; error?: ZodError },
    c: Context,
): Response | void {
    if (!result.success && result.error) {
        return problemResponse(c, result.error);
    }
}
