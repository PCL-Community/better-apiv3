import { resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const backend = process.env.APIV3_WEB_URL ?? "http://127.0.0.1:3400";
const backendOrigin = process.env.APIV3_PROXY_ORIGIN ?? "http://localhost:3400";

// The Rust web process serves /control and /v3 on port 3400. The development
// server proxies them and rewrites Origin so the CSRF check in the admin API
// accepts writes from http://localhost:5173.
export default defineConfig({
    plugins: [react(), tailwindcss()],
    resolve: {
        alias: {
            "@": resolve(import.meta.dirname, "./src"),
        },
    },
    server: {
        proxy: {
            "/control": {
                target: backend,
                changeOrigin: false,
                configure(proxy) {
                    proxy.on("proxyReq", (request) => {
                        request.setHeader("origin", backendOrigin);
                    });
                },
            },
            "/v3": {
                target: backend,
                changeOrigin: false,
            },
        },
    },
});
