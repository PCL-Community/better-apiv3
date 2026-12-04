"use client";

import { BaseStyles } from "@primer/react";
import { ThemeProvider } from "@primer/react/next";
import { useEffect } from "react";

type ColorMode = "auto" | "day" | "night";

export function PrimerProvider(
    {
        children,
        initialColorMode = "auto",
    }: {
        children: React.ReactNode;
        initialColorMode?: ColorMode;
    },
) {
    useEffect(() => {
        const localize = () => {
            document
                .querySelectorAll<HTMLElement>("[data-component=\"Dialog.CloseButton\"]")
                .forEach((element) => {
                    if (element.getAttribute("aria-label") !== "关闭") {
                        element.setAttribute("aria-label", "关闭");
                        element.setAttribute("title", "关闭");
                    }
                });
            document.querySelectorAll<HTMLElement>("[aria-label=\"Dismiss banner\"]").forEach((element) => {
                element.setAttribute("aria-label", "关闭提示");
                element.setAttribute("title", "关闭提示");
            });
        };
        localize();
        const observer = new MutationObserver(localize);
        observer.observe(document.body, { childList: true, subtree: true });
        return () => observer.disconnect();
    }, []);

    return (
        <ThemeProvider colorMode={initialColorMode} preventSSRMismatch>
            <BaseStyles
                style={{
                    minHeight: "100vh",
                    background: "var(--bgColor-default)",
                    color: "var(--fgColor-default)",
                }}
            >
                {children}
            </BaseStyles>
        </ThemeProvider>
    );
}
