import scalarUrl from "scalar-browser/browser/standalone.js?url";
import { useEffect, useState } from "react";
import { COLOR_MODE_COOKIE } from "@/lib/browser-settings";
import GlobalError from "@/views/error";
import { cookie, getTranslations } from "./language";

declare const Scalar: {
    createApiReference(target: string, options: Record<string, unknown>): void;
};

export function Reference({ admin }: { admin: boolean }) {
    const [error, setError] = useState(false);
    const colorMode = cookie(COLOR_MODE_COOKIE) ?? "auto";
    const t = getTranslations("Meta");

    useEffect(() => {
        const library = document.createElement("script");
        library.src = scalarUrl;

        library.onload = () => {
            Scalar.createApiReference("#reference", {
                url: admin ? "/control/openapi.json" : "/v3/openapi.json",
                darkMode:
                    colorMode === "night"
                    || (colorMode === "auto" && matchMedia("(prefers-color-scheme: dark)").matches),
                withDefaultFonts: false,
                telemetry: false,
                showDeveloperTools: "never",
                persistAuth: false,
            });
        };

        library.onerror = () => setError(true);

        document.head.appendChild(library);

        return () => {
            library.onload = null;
            library.remove();
        };
    }, [admin, colorMode]);

    return error ? (
        <GlobalError
            error={new Error("API reference")}
            reset={() => location.reload()}
        />
    ) : (
        <>
            <title>{admin ? t("adminApiDocsTitle") : t("apiDocsTitle")}</title>
            <div id="reference" />
        </>
    );
}
