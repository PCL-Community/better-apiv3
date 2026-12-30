import type { NextConfig } from "next";
import path from "node:path";

const config: NextConfig = {
    output: "export",
    distDir: process.env.NEXT_PUBLIC_APIV3_DEMO === "1" ? "dist-demo" : "dist",
    poweredByHeader: false,
    turbopack: { root: path.resolve(__dirname, "..") },
};

export default config;
