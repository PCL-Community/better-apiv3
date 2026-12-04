import {
    getFallbackChain,
    normalizeLocale,
    SUPPORTED_LOCALE_CODES,
} from "@/infrastructure/i18n/locales";
import {
    negotiateLocale,
    parseAcceptLanguage,
    selectTranslationLocale,
} from "@/infrastructure/i18n/negotiate";
import { describe, expect, it } from "vitest";

describe("locale normalization", () => {
    it("maps aliases to canonical locales", () => {
        expect(normalizeLocale("zh")).toBe("zh-CN");
        expect(normalizeLocale("zh-Hans-CN")).toBe("zh-CN");
        expect(normalizeLocale("zh-Hant-HK")).toBe("zh-TW");
        expect(normalizeLocale("en")).toBe("en-US");
        expect(normalizeLocale("en_GB")).toBe("en-GB");
        expect(normalizeLocale("ja")).toBe("ja-JP");
        expect(normalizeLocale("fr")).toBe("fr-FR");
        expect(normalizeLocale("es")).toBe("es-ES");
        expect(normalizeLocale("de")).toBeNull();
    });

    it("provides explicit fallback chains", () => {
        expect(getFallbackChain("en-GB")).toEqual(["en-GB", "en-US", "zh-CN"]);
        expect(getFallbackChain("zh-TW")).toEqual(["zh-TW", "zh-CN"]);
        expect(getFallbackChain("de")).toEqual(["zh-CN"]);
    });
});

describe("Accept-Language parsing", () => {
    it("sorts by q value and drops q=0", () => {
        expect(parseAcceptLanguage("de;q=0.9, en;q=0.8, fr;q=0")).toEqual([
            { tag: "de", quality: 0.9 },
            { tag: "en", quality: 0.8 },
        ]);
    });
});

describe("locale negotiation", () => {
    it("prefers the explicit query locale", () => {
        expect(
            negotiateLocale({
                query: "en-GB",
                acceptLanguage: "ja-JP",
                supported: SUPPORTED_LOCALE_CODES,
                defaultLocale: "zh-CN",
            }),
        ).toEqual({
            requestedLocale: "en-GB",
            locale: "en-GB",
            fallbackUsed: false,
        });
    });

    it("uses the first supported Accept-Language entry", () => {
        expect(
            negotiateLocale({
                acceptLanguage: "de-DE, ja-JP;q=0.9, en;q=0.8",
                supported: SUPPORTED_LOCALE_CODES,
                defaultLocale: "zh-CN",
            }).locale,
        ).toBe("ja-JP");
    });

    it("falls back to the project default", () => {
        expect(
            negotiateLocale({
                acceptLanguage: "de-DE",
                supported: ["zh-CN", "en-US"],
                defaultLocale: "en-US",
            }).locale,
        ).toBe("en-US");
    });
});

describe("translation selection", () => {
    it("walks the fallback chain", () => {
        expect(
            selectTranslationLocale({
                requestedLocale: "en-GB",
                availableLocales: ["zh-CN"],
                projectDefaultLocale: "zh-CN",
            }),
        ).toEqual({ locale: "zh-CN", fallbackUsed: true });
    });

    it("returns null when no translation exists", () => {
        expect(
            selectTranslationLocale({
                requestedLocale: "en-GB",
                availableLocales: [],
                projectDefaultLocale: "zh-CN",
            }),
        ).toBeNull();
    });
});
