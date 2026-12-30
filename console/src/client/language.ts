import { createTranslator } from "next-intl";
import { UI_LOCALE_COOKIE, normalizeUiLocale, negotiateUiLocaleFromHeader } from "@/i18n/config";
import zh from "../../messages/zh-CN.json";
import en from "../../messages/en-US.json";

export function cookie(name: string) {
    return document.cookie
        .split("; ")
        .find((s) => s.startsWith(`${name}=`))
        ?.slice(name.length + 1);
}

const locale =
    normalizeUiLocale(cookie(UI_LOCALE_COOKIE))
    ?? negotiateUiLocaleFromHeader(navigator.languages.join(","));
export const messages = locale === "zh-CN" ? zh : en;

export function getLocale() {
    return locale;
}

export function getTranslations<N extends keyof typeof zh>(namespace: N) {
    return createTranslator({ locale, messages, namespace, timeZone: "UTC" });
}
