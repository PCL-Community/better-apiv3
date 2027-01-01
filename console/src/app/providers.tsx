import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { useLayoutEffect, useState } from "react";
import { IntlProvider } from "use-intl";

import { cookie, initialLocale, LocaleContext, messages } from "@/i18n/locale";
import { COLOR_MODE_COOKIE } from "@/lib/browser-settings";

import { PrimerProvider } from "./primer-provider";
import { queryClient } from "./query-client";
import { router } from "./router";

const mode = cookie(COLOR_MODE_COOKIE);
const colorMode = mode === "day" || mode === "night" ? mode : "auto";

export default function Console() {
    const [locale, setLocale] = useState(initialLocale);
    useLayoutEffect(() => {
        document.documentElement.lang = locale;
    }, [locale]);

    return (
        <LocaleContext value={setLocale}>
            <IntlProvider
                locale={locale}
                messages={messages[locale]}
                timeZone="UTC"
            >
                <PrimerProvider initialColorMode={colorMode}>
                    <QueryClientProvider client={queryClient}>
                        <RouterProvider router={router} />
                    </QueryClientProvider>
                </PrimerProvider>
            </IntlProvider>
        </LocaleContext>
    );
}
