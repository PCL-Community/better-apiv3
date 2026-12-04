import "@primer/primitives/dist/css/functional/size/radius.css";
import "@primer/primitives/dist/css/functional/themes/dark.css";
import "@primer/primitives/dist/css/functional/themes/light.css";
import "@primer/primitives/dist/css/functional/typography/typography.css";
import "./globals.css";

import { PrimerProvider } from "@/components/primer-provider";
import type { Metadata } from "next";
import { cookies } from "next/headers";
import React from "react";

export const metadata: Metadata = {
    title: {
        default: "better-apiv3",
        template: "%s | better-apiv3",
    },
    description: "多组织项目清单管理平台",
};

const colorModes = new Set(["auto", "day", "night"]);

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
    const storedColorMode = (
        await cookies()
    ).get("color-mode")?.value;
    const initialColorMode = colorModes.has(storedColorMode ?? "")
        ? (
            storedColorMode as "auto" | "day" | "night"
        )
        : "auto";

    return (
        <html
            lang="zh-CN"
            className="js-focus-visible"
            data-js-focus-visible=""
            data-color-mode={initialColorMode}
        >
        <body>
        <PrimerProvider initialColorMode={initialColorMode}>{children}</PrimerProvider>
        </body>
        </html>
    );
}
