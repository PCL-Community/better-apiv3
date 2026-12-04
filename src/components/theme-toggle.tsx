"use client";

import { GlobeIcon, MoonIcon, SunIcon } from "@primer/octicons-react";
import { IconButton } from "@primer/react";
import { useTheme } from "@primer/react/next";

export function ThemeToggle() {
    const { colorMode, setColorMode } = useTheme();

    const nextMode = colorMode === "day"
        ? "night"
        : colorMode === "night"
            ? "auto"
            : "day";
    const label = colorMode === "day"
        ? "浅色"
        : colorMode === "night"
            ? "深色"
            : "跟随系统";
    const icon = colorMode === "day"
        ? SunIcon
        : colorMode === "night"
            ? MoonIcon
            : GlobeIcon;

    return (
        <IconButton
            aria-label={`切换主题，当前${label}`}
            title={`主题：${label}`}
            icon={icon}
            variant="invisible"
            onClick={() => {
                document.cookie = `color-mode=${nextMode}; path=/; max-age=31536000; samesite=lax`;
                setColorMode(nextMode);
            }}
        />
    );
}
