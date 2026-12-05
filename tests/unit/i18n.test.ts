import { DEFAULT_UI_LOCALE, negotiateUiLocaleFromHeader, normalizeUiLocale } from "@/i18n/config";
import { KNOWN_API_ERROR_CODES, localizeApiError } from "@/i18n/errors";
import { ApiClientError } from "@/lib/api";
import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import enUS from "../../messages/en-US.json";
import zhCN from "../../messages/zh-CN.json";

type MessageNode = string | { [key: string]: MessageNode };

function flattenMessages(
    node: MessageNode,
    prefix = "",
    out: Record<string, string> = {},
): Record<string, string> {
    if (typeof node === "string") {
        out[prefix] = node;
        return out;
    }
    for (const [key, value] of Object.entries(node)) {
        const path = prefix
            ? `${prefix}.${key}`
            : key;
        flattenMessages(value, path, out);
    }
    return out;
}

/**
 * Extracts ICU argument variable names from a message string,
 * including outer variables in `{var, plural, ...}` / `{var, select, ...}` blocks
 * and nested placeholders inside plural/select branches.
 */
function extractIcuPlaceholders(message: string): string[] {
    const names = new Set<string>();

    function scan(str: string, start: number, end: number) {
        let i = start;
        while (i < end) {
            const ch = str[i];
            if (ch === "'") {
                // ICU single-quote escaping: '' is a literal apostrophe, otherwise quoted literal
                if (i + 1 < end && str[i + 1] === "'") {
                    i += 2;
                    continue;
                }
                const nextQuote = str.indexOf("'", i + 1);
                if (nextQuote !== -1 && nextQuote < end) {
                    i = nextQuote + 1;
                    continue;
                }
            }
            if (ch === "{") {
                let depth = 1;
                let j = i + 1;
                while (j < end && depth > 0) {
                    if (str[j] === "{") {
                        depth += 1;
                    } else if (str[j] === "}") {
                        depth -= 1;
                    }
                    j += 1;
                }
                const block = str.slice(i + 1, j - 1);
                const commaIdx = block.indexOf(",");
                if (commaIdx === -1) {
                    const varName = block.trim();
                    if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(varName)) {
                        names.add(varName);
                    }
                } else {
                    const varName = block.slice(0, commaIdx).trim();
                    if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(varName)) {
                        names.add(varName);
                    }
                    const rest = block.slice(commaIdx + 1);
                    const secondComma = rest.indexOf(",");
                    if (secondComma !== -1) {
                        const kind = rest.slice(0, secondComma).trim();
                        if (kind === "plural" || kind === "select" || kind === "selectordinal") {
                            const branches = rest.slice(secondComma + 1);
                            let k = 0;
                            while (k < branches.length) {
                                const open = branches.indexOf("{", k);
                                if (open === -1) {
                                    break;
                                }
                                let branchDepth = 1;
                                let m = open + 1;
                                while (m < branches.length && branchDepth > 0) {
                                    if (branches[m] === "{") {
                                        branchDepth += 1;
                                    } else if (branches[m] === "}") {
                                        branchDepth -= 1;
                                    }
                                    m += 1;
                                }
                                scan(branches, open + 1, m - 1);
                                k = m;
                            }
                        }
                    }
                }
                i = j;
                continue;
            }
            i += 1;
        }
    }

    scan(message, 0, message.length);
    return [...names].sort();
}

function extractRichTags(message: string): string[] {
    const tags = new Set<string>();
    const regex = /<([a-zA-Z][a-zA-Z0-9_-]*)>[\s\S]*?<\/\1>/g;
    let match: RegExpExecArray | null;
    while ((
               match = regex.exec(message)
           ) !== null) {
        if (match[1]) {
            tags.add(match[1]);
        }
    }
    return [...tags].sort();
}

describe("UI locale normalization & negotiation", () => {
    it("normalizes supported zh and en variants", () => {
        expect(normalizeUiLocale("zh")).toBe("zh-CN");
        expect(normalizeUiLocale("zh-CN")).toBe("zh-CN");
        expect(normalizeUiLocale("zh-TW")).toBe("zh-CN");
        expect(normalizeUiLocale("zh_Hans_CN")).toBe("zh-CN");
        expect(normalizeUiLocale("en")).toBe("en-US");
        expect(normalizeUiLocale("en-US")).toBe("en-US");
        expect(normalizeUiLocale("en_GB")).toBe("en-US");
        expect(normalizeUiLocale("EN-AU")).toBe("en-US");
        expect(normalizeUiLocale("fr-FR")).toBeNull();
        expect(normalizeUiLocale("ja-JP")).toBeNull();
        expect(normalizeUiLocale("")).toBeNull();
        expect(normalizeUiLocale("   ")).toBeNull();
        expect(normalizeUiLocale(null)).toBeNull();
        expect(normalizeUiLocale(undefined)).toBeNull();
    });

    it("negotiates UI locale from Accept-Language respecting q weights", () => {
        expect(negotiateUiLocaleFromHeader(null)).toBe(DEFAULT_UI_LOCALE);
        expect(negotiateUiLocaleFromHeader("")).toBe(DEFAULT_UI_LOCALE);
        expect(negotiateUiLocaleFromHeader("en-US,en;q=0.9")).toBe("en-US");
        expect(negotiateUiLocaleFromHeader("en-GB;q=0.9,zh-CN;q=0.8")).toBe("en-US");
        expect(negotiateUiLocaleFromHeader("zh-CN;q=0.9,en-US;q=0.8")).toBe("zh-CN");
        expect(negotiateUiLocaleFromHeader("zh-TW,en-US;q=0.9")).toBe("zh-CN");
        expect(negotiateUiLocaleFromHeader("fr-FR,de-DE;q=0.9")).toBe(DEFAULT_UI_LOCALE);
        expect(negotiateUiLocaleFromHeader("fr-FR,en-AU;q=0.7")).toBe("en-US");
        expect(negotiateUiLocaleFromHeader("en-US;q=0,zh-CN;q=0.5")).toBe("zh-CN");
        expect(negotiateUiLocaleFromHeader("en-US;q=0")).toBe(DEFAULT_UI_LOCALE);
    });
});

describe("API error localization", () => {
    it("covers every known API error code in both message catalogs", () => {
        for (const code of KNOWN_API_ERROR_CODES) {
            expect(zhCN.ApiErrors[code]).toBeTruthy();
            expect(enUS.ApiErrors[code]).toBeTruthy();
        }
    });

    it("maps known ApiClientError codes and falls back cleanly", () => {
        const translator = (key: keyof typeof enUS.ApiErrors) => enUS.ApiErrors[key];

        expect(
            localizeApiError(
                new ApiClientError(409, "ROW_VERSION_CONFLICT", "raw"),
                translator,
                "fallback",
            ),
        ).toBe(enUS.ApiErrors.ROW_VERSION_CONFLICT);

        expect(
            localizeApiError(
                new ApiClientError(400, "UNKNOWN_CODE", "Custom server error"),
                translator,
                "fallback",
            ),
        ).toBe("Custom server error");

        expect(
            localizeApiError(new Error("Boom"), translator, "fallback"),
        ).toBe("Boom");

        expect(
            localizeApiError("non-error", translator, "fallback"),
        ).toBe("fallback");
    });
});

describe("message catalog parity (zh-CN vs en-US)", () => {
    const flatZh = flattenMessages(zhCN);
    const flatEn = flattenMessages(enUS);

    it("has identical recursive keys across zh-CN and en-US", () => {
        const zhKeys = Object.keys(flatZh).sort();
        const enKeys = Object.keys(flatEn).sort();

        expect(enKeys).toEqual(zhKeys);
        expect(zhKeys.length).toBeGreaterThan(500);
    });

    it("has no empty string translations", () => {
        for (const [key, value] of Object.entries(flatZh)) {
            expect(value.trim(), `zh-CN key "${key}" should not be empty`).not.toBe("");
        }
        for (const [key, value] of Object.entries(flatEn)) {
            expect(value.trim(), `en-US key "${key}" should not be empty`).not.toBe("");
        }
    });

    it("has matching ICU placeholders and rich tags for every key", () => {
        for (const [key, zhValue] of Object.entries(flatZh)) {
            const enValue = flatEn[key] ?? "";
            const zhVars = extractIcuPlaceholders(zhValue);
            const enVars = extractIcuPlaceholders(enValue);
            expect(enVars, `ICU placeholder mismatch for "${key}"`).toEqual(zhVars);

            const zhTags = extractRichTags(zhValue);
            const enTags = extractRichTags(enValue);
            expect(enTags, `Rich tag mismatch for "${key}"`).toEqual(zhTags);
        }
    });

    it("compiles every ICU message cleanly in next-intl for both locales", () => {
        for (const [locale, catalog, flat] of [
            ["zh-CN", zhCN, flatZh],
            ["en-US", enUS, flatEn],
        ] as const) {
            const t = createTranslator({
                locale,
                messages: catalog,
                onError(error) {
                    throw error;
                },
            });

            for (const [key, raw] of Object.entries(flat)) {
                const vars = extractIcuPlaceholders(raw);
                const tags = extractRichTags(raw);
                const values: Record<string, string | number> = {};
                for (const name of vars) {
                    values[name] = 2;
                }
                if (tags.length > 0) {
                    const richValues: Record<
                        string,
                        string | number | ((chunks: unknown) => string)
                    > = { ...values };
                    for (const tag of tags) {
                        richValues[tag] = (chunks) => `[${tag}:${String(chunks)}]`;
                    }
                    expect(() =>
                        t.rich(key as never, richValues as never),
                    ).not.toThrow();
                } else {
                    const rendered = t(key as never, values as never);
                    expect(rendered, `${locale}:${key} should render non-empty`).toBeTruthy();
                }
            }
        }
    });
});
