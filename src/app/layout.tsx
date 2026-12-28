import "@primer/primitives/dist/css/functional/size/radius.css";
import "@primer/primitives/dist/css/functional/themes/dark.css";
import "@primer/primitives/dist/css/functional/themes/light.css";
import "@primer/primitives/dist/css/functional/typography/typography.css";
import "./globals.css";

import { PrimerProvider } from "@/components/primer-provider";
import { COLOR_MODE_COOKIE } from "@/lib/browser-settings";
import type { Metadata } from "next";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import { cookies } from "next/headers";
import React from "react";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("Meta");
    return {
        title: {
            default: "better-apiv3",
            template: "%s | better-apiv3",
        },
        description: t("description"),
    };
}

const colorModes = new Set(["auto", "day", "night"]);

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
    const [cookieStore, locale, messages] = await Promise.all([
        cookies(),
        getLocale(),
        getMessages(),
    ]);
    const storedColorMode = cookieStore.get(COLOR_MODE_COOKIE)?.value;
    const initialColorMode = colorModes.has(storedColorMode ?? "")
        ? (storedColorMode as "auto" | "day" | "night")
        : "auto";

    return (
        <html
            lang={locale}
            className="js-focus-visible"
            data-js-focus-visible=""
            data-color-mode={initialColorMode}
        >
            <body>
                <NextIntlClientProvider
                    locale={locale}
                    messages={messages}
                >
                    <PrimerProvider initialColorMode={initialColorMode}>{children}</PrimerProvider>
                </NextIntlClientProvider>
            </body>
        </html>
    );
}
