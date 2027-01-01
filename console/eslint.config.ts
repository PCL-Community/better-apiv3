import hooks from "eslint-plugin-react-hooks";
import { defineConfig } from "eslint/config";
import typescript from "typescript-eslint";

export default defineConfig([
    { ignores: ["src/api/generated/api.d.ts", "src/routeTree.gen.ts"] },
    ...typescript.configs.recommended,
    {
        files: ["src/**/*.{ts,tsx}", "vite.config.ts"],
        plugins: { "react-hooks": { meta: hooks.meta, rules: hooks.rules } },
        rules: {
            curly: ["error", "all"],
            "react-hooks/rules-of-hooks": "error",
            "react-hooks/exhaustive-deps": "error",
        },
    },
]);
