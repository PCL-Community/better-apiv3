"use client";

import { COLOR_MODE_COOKIE } from "@/lib/browser-settings";
import { DeviceDesktopIcon, MoonIcon, SunIcon } from "@primer/octicons-react";
import { IconButton } from "@primer/react";
import { useTheme } from "@primer/react/next";
import { useTranslations } from "next-intl";

export function ThemeToggle() {
    const { colorMode, setColorMode } = useTheme();
    const t = useTranslations("Nav");

    const nextMode = colorMode === "day" ? "night" : colorMode === "night" ? "auto" : "day";
    const modeLabel =
        colorMode === "day"
            ? t("themeDay")
            : colorMode === "night"
              ? t("themeNight")
              : t("themeAuto");
    const icon =
        colorMode === "day" ? SunIcon : colorMode === "night" ? MoonIcon : DeviceDesktopIcon;

    return (
        <IconButton
            aria-label={t("themeAriaLabel", { mode: modeLabel })}
            title={t("themeTitle", { mode: modeLabel })}
            icon={icon}
            variant="invisible"
            onClick={() => {
                const secure = window.location.protocol === "https:" ? "; secure" : "";
                document.cookie = `${COLOR_MODE_COOKIE}=${nextMode}; path=/; max-age=31536000; samesite=lax${secure}`;
                document.documentElement.dataset.colorMode =
                    nextMode === "day" ? "light" : nextMode === "night" ? "dark" : "auto";
                setColorMode(nextMode);
            }}
        />
    );
}
