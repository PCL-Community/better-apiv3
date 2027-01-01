import { GlobeIcon } from "@primer/octicons-react";
import { ActionList, ActionMenu } from "@primer/react";
import { useContext } from "react";
import { useLocale, useTranslations } from "use-intl";

import { UI_LOCALE_COOKIE, UI_LOCALE_LABELS, UI_LOCALES, type UiLocale } from "@/i18n/config";
import { LocaleContext } from "@/i18n/locale";

function persistUiLocaleCookie(nextLocale: UiLocale) {
    const secure = window.location.protocol === "https:" ? "; secure" : "";
    document.cookie = `${UI_LOCALE_COOKIE}=${nextLocale}; path=/; max-age=31536000; samesite=lax${secure}`;
}

export function LanguageSwitcher({ compact = false }: { compact?: boolean }) {
    const locale = useLocale() as UiLocale;
    const setLocale = useContext(LocaleContext);
    const t = useTranslations("Nav");

    const current = UI_LOCALE_LABELS[locale] ?? UI_LOCALE_LABELS["zh-CN"];

    function selectLocale(nextLocale: UiLocale) {
        if (nextLocale === locale) {
            return;
        }
        persistUiLocaleCookie(nextLocale);
        setLocale(nextLocale);
    }

    return (
        <ActionMenu>
            <ActionMenu.Button
                aria-label={t("switchLanguage")}
                title={t("switchLanguage")}
                variant="invisible"
                size="small"
                leadingVisual={GlobeIcon}
                className="admin-lang-switcher"
            >
                {compact ? (
                    <span className="admin-lang-label">{current.shortLabel}</span>
                ) : (
                    current.label
                )}
            </ActionMenu.Button>
            <ActionMenu.Overlay align="end">
                <ActionList
                    selectionVariant="single"
                    style={{ minWidth: 168 }}
                >
                    <ActionList.Group>
                        <ActionList.GroupHeading>
                            {t("languageMenuHeading")}
                        </ActionList.GroupHeading>
                        {UI_LOCALES.map((code) => (
                            <ActionList.Item
                                key={code}
                                selected={code === locale}
                                onSelect={() => selectLocale(code)}
                            >
                                {UI_LOCALE_LABELS[code].label}
                                <ActionList.Description variant="inline">
                                    {code}
                                </ActionList.Description>
                            </ActionList.Item>
                        ))}
                    </ActionList.Group>
                </ActionList>
            </ActionMenu.Overlay>
        </ActionMenu>
    );
}
