import { isE2EAuthEnabled } from "@/infrastructure/auth/e2e";
import { getSessionCookie } from "better-auth/cookies";
import { type NextRequest, NextResponse } from "next/server";

export function proxy(request: NextRequest) {
    const { pathname } = request.nextUrl;

    if (pathname.startsWith("/admin") && !isE2EAuthEnabled()) {
        const sessionCookie = getSessionCookie(request);
        if (!sessionCookie) {
            return NextResponse.redirect(new URL("/login", request.url));
        }
    }

    const requestId = request.headers.get("x-request-id") ?? crypto.randomUUID();
    const requestHeaders = new Headers(request.headers);
    requestHeaders.set("x-request-id", requestId);

    const response = NextResponse.next({
        request: {
            headers: requestHeaders,
        },
    });
    response.headers.set("x-request-id", requestId);

    return response;
}

export const config = {
    matcher: ["/admin/:path*", "/api/v3/:path*", "/v3/:path*", "/api/auth/:path*"],
};
