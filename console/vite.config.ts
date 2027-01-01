import { inferFullPath, type GeneratorPlugin } from "@tanstack/router-generator";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL(".", import.meta.url));

const paths = new Set<string>();
const entries: GeneratorPlugin = {
    name: "console-entries",
    onRouteTreeChanged({ routeNodes }) {
        paths.clear();
        for (const route of routeNodes) {
            if (route.children?.length) {
                continue;
            }

            const path = inferFullPath(route)
                .replace(/\/$/, "")
                .replace(/\$(\w+)/g, "{$1}");
            if (path.includes("{format}")) {
                for (const format of ["apt", "rpm"]) {
                    paths.add(path.replace("{format}", format));
                }
            } else {
                paths.add(path);
            }
        }
    },
};

export default defineConfig(({ mode }) => ({
    plugins: [
        {
            name: "console-redirect",
            apply: "serve",
            configureServer(server) {
                server.middlewares.use((req, res, next) => {
                    if (
                        (req.method === "GET" || req.method === "HEAD")
                        && req.url?.split("?")[0] === "/"
                    ) {
                        res.writeHead(307, { Location: "/admin" }).end();
                        return;
                    }
                    next();
                });
            },
        },
        tanstackRouter({ target: "react", autoCodeSplitting: true, plugins: [entries] }),
        react(),
        {
            name: "console-pages",
            apply: "build",
            generateBundle() {
                if (!paths.size) {
                    this.error("No console pages generated");
                }
                this.emitFile({
                    type: "asset",
                    fileName: "pages.json",
                    source: JSON.stringify([...paths].sort()),
                });
            },
        },
    ],
    envDir: false,
    server: {
        host: "localhost",
        port: 3400,
        strictPort: true,
        cors: false,
        fs: { allow: [root, resolve(root, "../node_modules")] },
        proxy: {
            "^/(?:control|v3|api/v3)(?:/|\\?|$)": {
                target: "http://127.0.0.1:3401",
                changeOrigin: false,
            },
        },
    },
    resolve: {
        alias: {
            "@": fileURLToPath(new URL("./src", import.meta.url)),
            "scalar-browser": dirname(require.resolve("@scalar/api-reference")),
        },
    },
    build: {
        outDir: mode === "demo" ? "dist-demo" : "dist",
        rolldownOptions: {
            output: {
                codeSplitting: {
                    includeDependenciesRecursively: false,
                    groups: [
                        {
                            name: "react",
                            priority: 2,
                            test: /\/node_modules\/(?:react|react-dom|scheduler)\//,
                        },
                        { name: "messages", priority: 1, test: /\/messages\/[^/]+\.json$/ },
                        { name: "console", tags: ["$initial"] },
                    ],
                },
            },
        },
    },
}));
