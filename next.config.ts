import type { NextConfig } from "next";

const isProduction = process.env.NODE_ENV === "production";

const securityHeaders = [
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    {
        key: "Permissions-Policy",
        value: "camera=(), microphone=(), geolocation=(), browsing-topics=()",
    },
    { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
    ...(
        isProduction
            ? [
                {
                    key: "Strict-Transport-Security",
                    value: "max-age=31536000; includeSubDomains",
                },
            ]
            : []
    ),
];

const nextConfig: NextConfig = {
    cacheComponents: false,
    output: "standalone",
    poweredByHeader: false,
    serverExternalPackages: ["pg", "pino", "pino-pretty"],
    turbopack: {
        rules: {
            "*.css": {
                loaders: ["@tailwindcss/turbopack"],
                as: "*.css",
            },
        },
    },
    async headers() {
        return [
            {
                source: "/(.*)",
                headers: securityHeaders,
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

export default nextConfig;
