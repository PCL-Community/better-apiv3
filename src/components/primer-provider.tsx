"use client";

import { BaseStyles } from "@primer/react";
import { ThemeProvider } from "@primer/react/next";
import { useTranslations } from "next-intl";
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
    const t = useTranslations("Common");
    const closeLabel = t("close");
    const dismissBannerLabel = t("dismissBanner");

    useEffect(() => {
        const localizeButtonLabel = (
            button: HTMLElement,
            label: string,
            markerAttr: string,
            defaultText: string,
        ) => {
            const labelledBy = button.getAttribute("aria-labelledby");
            if (labelledBy) {
                const tooltip = document.getElementById(labelledBy);
                if (
                    tooltip &&
                    (
                        tooltip.hasAttribute(markerAttr) || tooltip.textContent === defaultText
                    )
                ) {
                    tooltip.setAttribute(markerAttr, "true");
                    if (tooltip.textContent !== label) {
                        tooltip.textContent = label;
                    }
                }
                return;
            }
            if (button.hasAttribute(markerAttr) || button.getAttribute("aria-label")
                === defaultText) {
                button.setAttribute(markerAttr, "true");
                if (button.getAttribute("aria-label") !== label) {
                    button.setAttribute("aria-label", label);
                    button.setAttribute("title", label);
                }
            }
        };

        const localize = () => {
            document
                .querySelectorAll<HTMLElement>("[data-component=\"Dialog.CloseButton\"]")
                .forEach((button) => {
                    localizeButtonLabel(button, closeLabel, "data-i18n-close-button", "Close");
                });
            document
                .querySelectorAll<HTMLElement>(
                    "[data-component=\"Banner\"] button, [data-i18n-dismiss-banner], [aria-label=\"Dismiss banner\"]",
                )
                .forEach((button) => {
                    localizeButtonLabel(
                        button,
                        dismissBannerLabel,
                        "data-i18n-dismiss-banner",
                        "Dismiss banner",
                    );
                });
        };
        localize();
        const observer = new MutationObserver(localize);
        observer.observe(document.body, { childList: true, subtree: true });
        return () => observer.disconnect();
    }, [closeLabel, dismissBannerLabel]);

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
