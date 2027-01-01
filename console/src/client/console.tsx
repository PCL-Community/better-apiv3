import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "./queries";
import { RouterProvider } from "@tanstack/react-router";
import { IntlProvider } from "use-intl";
import { PrimerProvider } from "@/components/primer-provider";
import { COLOR_MODE_COOKIE } from "@/lib/browser-settings";
import { cookie, getLocale, messages } from "./language";
import { router } from "./routes";

const locale = getLocale();
const mode = cookie(COLOR_MODE_COOKIE);
const colorMode = mode === "day" || mode === "night" ? mode : "auto";

document.documentElement.lang = locale;

export default function Console() {
    return (
        <IntlProvider
            locale={locale}
            messages={messages}
            timeZone="UTC"
        >
            <PrimerProvider initialColorMode={colorMode}>
                <QueryClientProvider client={queryClient}>
                    <RouterProvider router={router} />
                </QueryClientProvider>
            </PrimerProvider>
        </IntlProvider>
    );
}
