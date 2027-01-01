import { createRouter, useRouterState } from "@tanstack/react-router";
import React from "react";
import { useTranslations } from "use-intl";

import { routeTree } from "@/routeTree.gen";

import { parseSearch, stringifySearch } from "./navigation";
import { queryClient } from "./query-client";
import { cancelConfirmations } from "./session-events";

function Ready({ children }: { children: React.ReactNode }): React.JSX.Element {
    const t = useTranslations("Common");
    const initial = useRouterState({ select: (state) => state.matches.length === 0 });
    return (
        <>
            {initial && (
                <div
                    role="status"
                    aria-busy="true"
                    aria-label={t("loadingAriaLabel")}
                />
            )}
            {children}
        </>
    );
}

export const router = createRouter({
    context: {
        queryClient,
        currentPath: (): string | undefined => router.state.resolvedLocation?.pathname,
    },
    routeTree,
    InnerWrap: Ready,
    parseSearch,
    stringifySearch,
    defaultPreload: false,
    defaultPreloadStaleTime: 0,
    defaultGcTime: 0,
    caseSensitive: true,
});

router.subscribe("onBeforeNavigate", ({ pathChanged }) => {
    if (pathChanged) {
        cancelConfirmations();
    }
});

declare module "@tanstack/react-router" {
    interface Register {
        router: typeof router;
    }
}
