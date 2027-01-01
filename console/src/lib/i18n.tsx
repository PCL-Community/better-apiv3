import IntlMessageFormat from "intl-messageformat";
import {
    createContext,
    useCallback,
    useContext,
    useEffect,
    useMemo,
    useState,
    type ReactNode,
} from "react";
import en from "../../messages/en-US.json";
import zh from "../../messages/zh-CN.json";

export type Locale = "zh-CN" | "en-US";
export const UI_LOCALE_COOKIE = "ui-locale";

const catalogs: Record<Locale, unknown> = {
    "zh-CN": zh,
    "en-US": en,
};

type Values = Record<string, string | number | boolean | undefined>;

function readCookie(name: string): string | undefined {
    return document.cookie
        .split("; ")
        .find((entry) => entry.startsWith(`${name}=`))
        ?.slice(name.length + 1);
}

function initialLocale(): Locale {
    const stored = readCookie(UI_LOCALE_COOKIE);
    if (stored === "zh-CN" || stored === "en-US") {
        return stored;
    }
    const languages = navigator.languages?.length ? navigator.languages : [navigator.language];
    return languages.some((language) => /^zh\b/i.test(language)) ? "zh-CN" : "en-US";
}

function lookup(locale: Locale, key: string): string | undefined {
    let node: unknown = catalogs[locale];
    for (const part of key.split(".")) {
        if (typeof node !== "object" || node === null || !(part in node)) {
            return undefined;
        }
        node = (node as Record<string, unknown>)[part];
    }
    return typeof node === "string" ? node : undefined;
}

const formatters = new Map<string, IntlMessageFormat>();

export function translate(locale: Locale, namespace: string, key: string, values?: Values): string {
    const path = key.startsWith(`${namespace}.`) ? key : `${namespace}.${key}`;
    const pattern = lookup(locale, path) ?? lookup("zh-CN", path) ?? path;
    if (!values) {
        return pattern;
    }
    const cacheKey = `${locale}\u0000${pattern}`;
    let formatter = formatters.get(cacheKey);
    if (!formatter) {
        formatter = new IntlMessageFormat(pattern, locale, undefined, {
            ignoreTag: true,
        });
        formatters.set(cacheKey, formatter);
    }
    return String(formatter.format(values));
}

type I18nContextValue = {
    locale: Locale;
    setLocale: (locale: Locale) => void;
    t: (namespace: string, key: string, values?: Values) => string;
};

const I18nContext = createContext<I18nContextValue | undefined>(undefined);

export function I18nProvider({ children }: { children: ReactNode }) {
    const [locale, setLocaleState] = useState<Locale>(() => initialLocale());

    useEffect(() => {
        document.documentElement.lang = locale;
    }, [locale]);

    const setLocale = useCallback((next: Locale) => {
        document.cookie = `${UI_LOCALE_COOKIE}=${next}; path=/; max-age=31536000; samesite=lax`;
        setLocaleState(next);
    }, []);

    const value = useMemo<I18nContextValue>(
        () => ({
            locale,
            setLocale,
            t: (namespace, key, values) => translate(locale, namespace, key, values),
        }),
        [locale, setLocale],
    );

    return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

function useI18n() {
    const context = useContext(I18nContext);
    if (!context) {
        throw new Error("i18n hooks must be used within I18nProvider");
    }
    return context;
}

export function useLocale() {
    return useI18n().locale;
}

export function useSetLocale() {
    return useI18n().setLocale;
}

export function useTranslations(namespace: string) {
    const { t } = useI18n();
    return useCallback((key: string, values?: Values) => t(namespace, key, values), [namespace, t]);
}

export function useTranslate() {
    return useI18n().t;
}
