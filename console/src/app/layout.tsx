import "@primer/primitives/dist/css/functional/size/radius.css";
import "@primer/primitives/dist/css/functional/themes/dark.css";
import "@primer/primitives/dist/css/functional/themes/light.css";
import "@primer/primitives/dist/css/functional/typography/typography.css";
import "@/views/globals.css";

import { COLOR_MODE_COOKIE } from "@/lib/browser-settings";
import React from "react";

const initialTheme = `(() => {
    const cookies = document.cookie.split("; ");
    if (cookies.includes("${COLOR_MODE_COOKIE}=night")) document.documentElement.dataset.colorMode = "dark";
    if (cookies.includes("${COLOR_MODE_COOKIE}=day")) document.documentElement.dataset.colorMode = "light";
})();`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
    return (
        <html
            lang="zh-CN"
            className="js-focus-visible"
            data-js-focus-visible=""
            data-color-mode="auto"
            data-light-theme="light"
            data-dark-theme="dark"
            suppressHydrationWarning
        >
            <head>
                <script dangerouslySetInnerHTML={{ __html: initialTheme }} />
                <link
                    rel="icon"
                    href="/icon.svg"
                    type="image/svg+xml"
                />
            </head>
            <body>{children}</body>
        </html>
    );
}
