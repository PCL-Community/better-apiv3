import { getAuth } from "@/infrastructure/auth/auth";
import { limited, requestScope, rejectedResponse } from "@/infrastructure/http/admission";
import { ApiError } from "@/infrastructure/http/errors";
import { enforceRate } from "@/infrastructure/http/rate-limit";
import { toNextJsHandler } from "better-auth/next-js";

export const runtime = "nodejs";

let handlers: ReturnType<typeof toNextJsHandler> | undefined;

function getHandlers() {
    handlers ??= toNextJsHandler(getAuth());
    return handlers;
}

async function authBody(request: Request, signal: AbortSignal) {
    if (!request.body) {
        return undefined;
    }
    const limit = 64 * 1024;
    const reader = request.body.getReader();
    const buffer = new Uint8Array(limit);
    let offset = 0;
    try {
        for (;;) {
            signal.throwIfAborted();
            const { value, done } = await reader.read();
            if (done) {
                return buffer.subarray(0, offset);
            }
            if (offset + value.byteLength > limit) {
                await reader.cancel().catch(() => undefined);
                throw new ApiError(413, "BODY_TOO_LARGE", "登录请求内容过大");
            }
            buffer.set(value, offset);
            offset += value.byteLength;
        }
    } finally {
        reader.releaseLock();
    }
}

async function handle(request: Request) {
    const path = new URL(request.url).pathname;
    const group = path.startsWith("/api/auth/callback/")
        ? "callback"
        : path.startsWith("/api/auth/sign-in/")
          ? "signin"
          : "session";
    const address = requestScope.getStore()?.address ?? "unknown";
    const timeout = AbortSignal.timeout(30_000);
    const signal = AbortSignal.any([request.signal, timeout]);
    try {
        return await limited([{ group, max: group === "session" ? 32 : 12 }], async () => {
            await enforceRate(
                "auth_" + group,
                address,
                group === "signin" ? 30 : group === "callback" ? 60 : 600,
            );
            const headers = new Headers(request.headers);
            headers.set("x-apiv3-client-ip", address);
            const body = request.method === "POST" ? await authBody(request, signal) : undefined;
            const req = new Request(request.url, { method: request.method, headers, signal, body });
            return requestScope.run({ address, signal }, async () => {
                const handler = request.method === "POST" ? getHandlers().POST : getHandlers().GET;
                return handler(req);
            });
        });
    } catch (error) {
        if (timeout.aborted) {
            return rejectedResponse(ApiError.unavailable("AUTH_TIMEOUT", "登录超时，请重新登录"));
        }
        return rejectedResponse(error);
    }
}

export { handle as GET, handle as POST };
