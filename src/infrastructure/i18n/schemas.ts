import { z } from "@hono/zod-openapi";

import { normalizeProjectLocale } from "./locales";

export const LocaleSchema = z
    .string()
    .trim()
    .min(2)
    .max(35)
    .transform((value, ctx) => {
        const locale = normalizeProjectLocale(value);
        if (!locale) {
            ctx.addIssue({ code: "custom", message: "语言代码格式不正确" });
            return z.NEVER;
        }
        return locale;
    });
