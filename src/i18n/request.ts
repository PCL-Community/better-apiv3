import { getRequestConfig } from "next-intl/server";
import { cookies, headers } from "next/headers";

import {
    negotiateUiLocaleFromHeader,
    normalizeUiLocale,
    UI_LOCALE_COOKIE,
    type UiLocale,
} from "./config";

export async function resolveUiLocale(): Promise<UiLocale> {
    const cookieStore = await cookies();
    const cookieLocale = normalizeUiLocale(cookieStore.get(UI_LOCALE_COOKIE)?.value);
    if (cookieLocale) {
        return cookieLocale;
    }
    const headerStore = await headers();
    return negotiateUiLocaleFromHeader(headerStore.get("accept-language"));
}

export default getRequestConfig(async () => {
    const locale = await resolveUiLocale();
    const messages = (
        await import(`../../messages/${locale}.json`)
    ).default;

    return {
        locale,
        messages,
    };
});
