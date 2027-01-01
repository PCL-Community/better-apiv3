import react from "@vitejs/plugin-react";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const require = createRequire(import.meta.url);

export default defineConfig(({ mode }) => ({
    plugins: [react()],
    envDir: false,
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
