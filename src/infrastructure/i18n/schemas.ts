import { z } from "@hono/zod-openapi";

import { isSupportedLocale, normalizeLocale } from "./locales";

export const LocaleSchema = z
    .string()
    .trim()
    .min(2)
    .max(35)
    .refine((value) => isSupportedLocale(value), { message: "不支持的语言" })
    .transform((value) => normalizeLocale(value) ?? value);
