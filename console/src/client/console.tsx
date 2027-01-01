"use client";

import { PrimerProvider } from "@/components/primer-provider";
import { activatePage, ApiClientError, startLoad } from "@/lib/api";
import { COLOR_MODE_COOKIE } from "@/lib/browser-settings";
import AdminLayout from "@/views/admin/layout";
import GlobalError from "@/views/error";
import NotFound from "@/views/not-found";
import { NextIntlClientProvider } from "next-intl";
import { type ReactNode, useEffect, useLayoutEffect, useState } from "react";
import { type Account, requireAccount } from "./accounts";
import { cookie, getLocale, getTranslations, messages } from "./language";
import { adminLink, PagePath, useRouter } from "./navigation";
import { renderPage } from "./routes";

declare const Scalar: {
    createApiReference(target: string, options: Record<string, unknown>): void;
};

const locale = getLocale();
const mode = cookie(COLOR_MODE_COOKIE);
const colorMode = mode === "day" || mode === "night" ? mode : "auto";

document.documentElement.lang = locale;

function destination() {
    const url = new URLSearchParams(location.search).get("destination");

    if (!url || !/^\/admin(?:$|[/?])/.test(url)) {
        return "/admin";
    }

    const next = new URL(url, location.origin);

    return next.origin === location.origin && /^\/admin(?:$|\/)/.test(next.pathname)
        ? next.pathname + next.search
        : "/admin";
}

function Reference({ admin }: { admin: boolean }) {
    const [error, setError] = useState(false);
    const t = getTranslations("Meta");

    useEffect(() => {
        const library = document.createElement("script");
        library.src = "/_next/static/scalar.js";

        library.onload = () => {
            Scalar.createApiReference("#reference", {
                url: admin ? "/control/openapi.json" : "/v3/openapi.json",
                darkMode:
                    colorMode === "night"
                    || (colorMode === "auto" && matchMedia("(prefers-color-scheme: dark)").matches),
                withDefaultFonts: false,
                telemetry: false,
                showDeveloperTools: "never",
                persistAuth: false,
            });
        };

        library.onerror = () => setError(true);

        document.head.appendChild(library);

        return () => {
            library.onload = null;
            library.remove();
        };
    }, [admin]);

    return error ? (
        <GlobalError
            error={new Error("API reference")}
            reset={() => location.reload()}
        />
    ) : (
        <>
            <title>{admin ? t("adminApiDocsTitle") : t("apiDocsTitle")}</title>
            <div id="reference" />
        </>
    );
}

type Screen = { account?: Account; content: ReactNode; key: string; signal: AbortSignal };

function Content() {
    const [page, setPage] = useState<Screen>();
    const router = useRouter();

    useLayoutEffect(() => {
        if (page) {
            activatePage(page.signal);
        }
    }, [page]);

    useEffect(() => {
        function followLink(event: MouseEvent) {
            const url = adminLink(event);
            if (!url) {
                return;
            }

            event.preventDefault();
            if (url.href !== location.href) {
                router.push(url.href);
            }
        }

        async function open() {
            const signal = startLoad();
            const url = new URL(location.href);
            const key = url.pathname;
            const login = key === "/login";
            const docs = key === "/docs" || key === "/admin/docs";

            let account: Account | undefined;

            try {
                if (key !== "/docs") {
                    try {
                        account = await requireAccount();

                        if (signal.aborted) {
                            return;
                        }

                        if (login) {
                            location.replace(destination());
                            return;
                        }
                    } catch (error) {
                        if (!login || !(error instanceof ApiClientError) || error.status !== 401) {
                            throw error;
                        }
                    }
                }

                if (signal.aborted) {
                    return;
                }

                if (docs) {
                    setPage({ key, signal, content: <Reference admin={!!account} /> });
                    return;
                }

                const { element, title } = await renderPage(url);

                if (signal.aborted) {
                    return;
                }

                document.title =
                    typeof title === "string" ? `${title} | better-apiv3` : "better-apiv3";
                setPage({ account, key, signal, content: element });

                if (url.hash) {
                    requestAnimationFrame(() =>
                        document.getElementById(url.hash.slice(1))?.scrollIntoView(),
                    );
                }
            } catch (error) {
                if (signal.aborted || (error instanceof ApiClientError && error.status === 401)) {
                    return;
                }

                const content =
                    error instanceof ApiClientError && [400, 403, 404].includes(error.status) ? (
                        await NotFound()
                    ) : (
                        <GlobalError
                            error={error instanceof Error ? error : new Error("Page load failed")}
                            reset={open}
                        />
                    );

                if (!signal.aborted) {
                    setPage({ key, signal, content, account });
                }
            }
        }

        function restore(event: PageTransitionEvent) {
            if (event.persisted) {
                location.reload();
            }
        }

        void open();

        document.addEventListener("click", followLink);
        addEventListener("apiv3:load", open);
        addEventListener("popstate", open);
        addEventListener("pageshow", restore);

        return () => {
            document.removeEventListener("click", followLink);
            removeEventListener("apiv3:load", open);
            removeEventListener("popstate", open);
            removeEventListener("pageshow", restore);

            startLoad();
        };
    }, [router]);

    if (!page) {
        return (
            <div
                role="status"
                aria-busy="true"
                aria-label={messages.Common.loadingAriaLabel}
            />
        );
    }

    return page.account ? (
        <PagePath value={page.key}>
            <AdminLayout session={page.account}>{page.content}</AdminLayout>
        </PagePath>
    ) : (
        page.content
    );
}

export default function Console() {
    return (
        <NextIntlClientProvider
            locale={locale}
            messages={messages}
            timeZone="UTC"
        >
            <PrimerProvider initialColorMode={colorMode}>
                <Content />
            </PrimerProvider>
        </NextIntlClientProvider>
    );
}
