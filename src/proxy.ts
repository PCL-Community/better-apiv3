import { isE2EAuthEnabled } from "@/infrastructure/auth/e2e";
import { getSessionCookie } from "better-auth/cookies";
import { type NextRequest, NextResponse } from "next/server";

function collectS3Origins(): string[] {
    const origins = new Set<string>();
    for (const raw of [process.env.S3_PUBLIC_ENDPOINT, process.env.S3_ENDPOINT]) {
        if (!raw) {
            continue;
        }
        try {
            origins.add(new URL(raw).origin);
        } catch {
            // ignore invalid URL
        }
    }
    return Array.from(origins);
}

function buildContentSecurityPolicy(nonce: string): string {
    const isDev = process.env.NODE_ENV !== "production";
    const connectSources = ["'self'", ...collectS3Origins()].join(" ");
    const directives = [
        "default-src 'self'",
        `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev
            ? " 'unsafe-eval'"
            : ""}`,
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' blob: data: https://avatars.githubusercontent.com",
        "font-src 'self' data:",
        `connect-src ${connectSources}`,
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'",
        ...(
            isDev
                ? []
                : ["upgrade-insecure-requests"]
        ),
    ];
    return directives.join("; ");
}

function shouldApplyHtmlCsp(pathname: string): boolean {
    if (pathname === "/admin/docs" || pathname.startsWith("/admin/docs/")) {
        return false;
    }
    return pathname === "/login" || pathname === "/admin" || pathname.startsWith("/admin/");
}

export function proxy(request: NextRequest) {
    const { pathname } = request.nextUrl;

    if (pathname.startsWith("/admin") && !isE2EAuthEnabled()) {
        const sessionCookie = getSessionCookie(request);
        if (!sessionCookie) {
            return NextResponse.redirect(new URL("/login", request.url));
        }
    }

    const rawRequestId = request.headers.get("x-request-id")?.trim();
    const requestId =
        rawRequestId && /^[A-Za-z0-9._-]{1,128}$/.test(rawRequestId)
            ? rawRequestId
            : crypto.randomUUID();
    const requestHeaders = new Headers(request.headers);
    requestHeaders.set("x-request-id", requestId);

    let cspHeader: string | null = null;
    if (shouldApplyHtmlCsp(pathname)) {
        const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
        cspHeader = buildContentSecurityPolicy(nonce);
        requestHeaders.set("x-nonce", nonce);
        requestHeaders.set("Content-Security-Policy", cspHeader);
    }

    const response = NextResponse.next({
        request: {
            headers: requestHeaders,
        },
    });
    response.headers.set("x-request-id", requestId);
    if (cspHeader) {
        response.headers.set("Content-Security-Policy", cspHeader);
    }

    return response;
}

export const config = {
    matcher: ["/admin/:path*", "/login", "/api/v3/:path*", "/v3/:path*", "/api/auth/:path*"],
};
