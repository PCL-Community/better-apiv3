import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";
import http from "node:http";

if (process.env.NODE_ENV === "development" && process.env.NODE_USE_ENV_PROXY === "1") {
    http.setGlobalProxyFromEnv?.();
}

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

const isProduction = process.env.NODE_ENV === "production";

const securityHeaders = [
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    {
        key: "Permissions-Policy",
        value: "camera=(), microphone=(), geolocation=(), browsing-topics=()",
    },
    { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
];

export const productionSecurityHeaders = [
    ...securityHeaders,
    {
        key: "Strict-Transport-Security",
        value: "max-age=31536000; includeSubDomains",
    },
];

const nextConfig: NextConfig = {
    cacheComponents: false,
    distDir: process.env.NEXT_DIST_DIR ?? ".next",
    poweredByHeader: false,
    serverExternalPackages: ["ssh2-sftp-client", "pg", "pino", "pino-pretty"],
    async headers() {
        return [
            {
                source: "/(.*)",
                headers: isProduction
                    ? productionSecurityHeaders
                    : securityHeaders,
            },
            {
                source: "/admin/:path*",
                headers: [{ key: "Cache-Control", value: "private, no-store" }],
            },
            {
                source: "/login",
                headers: [{ key: "Cache-Control", value: "no-store" }],
            },
            {
                source: "/api/auth/:path*",
                headers: [{ key: "Cache-Control", value: "no-store" }],
            },
        ];
    },
};

export default withNextIntl(nextConfig);
