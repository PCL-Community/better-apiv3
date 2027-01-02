import { DeviceDesktopIcon, MoonIcon, SunIcon } from "@primer/octicons-react";
import { ActionList, ActionMenu, IconButton } from "@primer/react";
import { useTheme } from "@primer/react/next";
import { useTranslations } from "use-intl";

import { COLOR_MODE_COOKIE } from "@/lib/browser-settings";

type ThemeMode = "day" | "night" | "auto";

export function ThemeToggle() {
    const { colorMode, setColorMode } = useTheme();
    const t = useTranslations("Nav");

    const modeLabel =
        colorMode === "day"
            ? t("themeDay")
            : colorMode === "night"
              ? t("themeNight")
              : t("themeAuto");
    const icon =
        colorMode === "day" ? SunIcon : colorMode === "night" ? MoonIcon : DeviceDesktopIcon;
    const options: ReadonlyArray<{
        mode: ThemeMode;
        label: string;
        icon: typeof SunIcon;
    }> = [
        { mode: "day", label: t("themeDay"), icon: SunIcon },
        { mode: "night", label: t("themeNight"), icon: MoonIcon },
        { mode: "auto", label: t("themeAuto"), icon: DeviceDesktopIcon },
    ];

    function selectMode(nextMode: ThemeMode) {
        const secure = window.location.protocol === "https:" ? "; secure" : "";
        document.cookie = `${COLOR_MODE_COOKIE}=${nextMode}; path=/; max-age=31536000; samesite=lax${secure}`;
        document.documentElement.dataset.colorMode =
            nextMode === "day" ? "light" : nextMode === "night" ? "dark" : "auto";
        setColorMode(nextMode);
    }

    return (
        <ActionMenu>
            <ActionMenu.Anchor>
                <IconButton
                    aria-label={t("themeAriaLabel", { mode: modeLabel })}
                    title={t("themeTitle", { mode: modeLabel })}
                    icon={icon}
                    variant="invisible"
                />
            </ActionMenu.Anchor>
            <ActionMenu.Overlay align="end">
                <ActionList
                    selectionVariant="single"
                    style={{ minWidth: 180 }}
                >
                    <ActionList.Group>
                        <ActionList.GroupHeading>
                            {t("themeMenuHeading")}
                        </ActionList.GroupHeading>
                        {options.map((option) => {
                            const OptionIcon = option.icon;
                            return (
                                <ActionList.Item
                                    key={option.mode}
                                    selected={colorMode === option.mode}
                                    onSelect={() => selectMode(option.mode)}
                                >
                                    <ActionList.LeadingVisual>
                                        <OptionIcon />
                                    </ActionList.LeadingVisual>
                                    {option.label}
                                </ActionList.Item>
                            );
                        })}
                    </ActionList.Group>
                </ActionList>
            </ActionMenu.Overlay>
        </ActionMenu>
    );
}
