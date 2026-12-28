import { normalizeProjectLocale } from "@/infrastructure/i18n/locales";
import {
    negotiateLocale,
    parseAcceptLanguage,
    selectTranslationLocale,
} from "@/infrastructure/i18n/negotiate";
import { describe, expect, it } from "vitest";

describe("project language tags", () => {
    it("keeps distinct region and script variants and canonicalizes input", () => {
        expect(normalizeProjectLocale(" pt_br ")).toBe("pt-BR");
        expect(normalizeProjectLocale("pt-PT")).toBe("pt-PT");
        expect(normalizeProjectLocale("zh-hant-hk")).toBe("zh-Hant-HK");
        expect(normalizeProjectLocale("de")).toBe("de");
        expect(normalizeProjectLocale("en/US")).toBeNull();
    });

    it("prefers the matching script and the project default for missing translations", () => {
        const supported = ["zh-CN", "de", "zh-TW", "en-US"];
        expect(negotiateLocale({ query: "zh-Hant-HK", supported }).locale).toBe("zh-TW");
        expect(
            selectTranslationLocale({
                requestedLocale: "pt-BR",
                availableLocales: supported,
                projectDefaultLocale: "de",
            }),
        ).toEqual({ locale: "de", fallbackUsed: true });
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
                supported: ["zh-CN", "en-US", "en-GB", "ja-JP"],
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
                supported: ["zh-CN", "en-US", "en-GB", "ja-JP"],
                defaultLocale: "zh-CN",
            }).locale,
        ).toBe("ja-JP");
    });

    it("retains the requested language when no project language matches", () => {
        const project = { supported: ["zh-CN", "en-US"], defaultLocale: "zh-CN" };
        expect(negotiateLocale({ ...project, query: "fr-FR", acceptLanguage: "fr-FR" })).toEqual({
            requestedLocale: "fr-FR",
            locale: "zh-CN",
            fallbackUsed: true,
        });
        expect(negotiateLocale(project)).toEqual({
            requestedLocale: "zh-CN",
            locale: "zh-CN",
            fallbackUsed: false,
        });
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
