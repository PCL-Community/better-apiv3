import en from "../../messages/en-US.json";
import zh from "../../messages/zh-CN.json";
import { createContext } from "react";

import {
    negotiateUiLocaleFromHeader,
    normalizeUiLocale,
    UI_LOCALE_COOKIE,
    type UiLocale,
} from "./config";

export function cookie(name: string) {
    return document.cookie
        .split("; ")
        .find((s) => s.startsWith(`${name}=`))
        ?.slice(name.length + 1);
}

export function initialLocale(): UiLocale {
    return (
        normalizeUiLocale(cookie(UI_LOCALE_COOKIE))
        ?? negotiateUiLocaleFromHeader(navigator.languages.join(","))
    );
}

export const messages = { "zh-CN": zh, "en-US": en };

export const LocaleContext = createContext<(locale: UiLocale) => void>(() => {
    throw new Error("LanguageSwitcher requires LocaleContext");
});
