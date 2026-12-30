import hooks from "eslint-plugin-react-hooks";
import { defineConfig } from "eslint/config";
import typescript from "typescript-eslint";

export default defineConfig([
    { ignores: ["src/client/api.d.ts"] },
    ...typescript.configs.recommended,
    {
        files: ["src/**/*.{ts,tsx}", "next.config.ts"],
        plugins: { "react-hooks": hooks },
        rules: {
            curly: ["error", "all"],
            "react-hooks/rules-of-hooks": "error",
            "react-hooks/exhaustive-deps": "error",
        },
    },
]);
