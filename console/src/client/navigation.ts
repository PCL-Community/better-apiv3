import { useBlocker, useRouter as useAppRouter, useRouterState } from "@tanstack/react-router";
import { usePageQueries, type Resource } from "./queries";
import { createContext, useCallback, useMemo } from "react";
import { ApiClientError, cancelPage } from "@/lib/api";

export const PagePath = createContext("/admin");

export function usePathname() {
    return useRouterState({ select: (state) => state.location.pathname });
}

export function useSearchParams() {
    const search = useRouterState({ select: (state) => state.location.searchStr });
    return useMemo(() => new URLSearchParams(search), [search]);
}

function isAdminPage(url: URL) {
    return url.origin === location.origin && /^\/admin(?:\/|$)/.test(url.pathname);
}

export function adminLink(event: MouseEvent) {
    if (
        event.defaultPrevented
        || event.button !== 0
        || event.metaKey
        || event.ctrlKey
        || event.shiftKey
        || event.altKey
    ) {
        return;
    }

    const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
    if (
        !(anchor instanceof HTMLAnchorElement)
        || (anchor.target && anchor.target !== "_self")
        || anchor.hasAttribute("download")
        || anchor.relList.contains("external")
    ) {
        return;
    }

    const url = new URL(anchor.href);
    if (!isAdminPage(url)) {
        return;
    }

    if (
        url.pathname === location.pathname
        && url.search === location.search
        && anchor.href.includes("#")
    ) {
        return;
    }

    return url;
}

export function notFound(): never {
    throw new ApiClientError(404, "NOT_FOUND", "Not found");
}

export function parseSearch(search: string) {
    return Object.fromEntries(new URLSearchParams(search));
}

export function stringifySearch(values: Record<string, unknown>) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(values)) {
        if (typeof value === "string") {
            query.set(key, value);
        }
    }

    return query.size ? "?" + query : "";
}

export function useUnsavedChanges(dirty: boolean) {
    return useBlocker({
        disabled: !dirty,
        withResolver: true,
        shouldBlockFn: ({ current, next }) =>
            current.pathname !== next.pathname
            || stringifySearch(current.search) !== stringifySearch(next.search),
    });
}

export function useRefresh() {
    const router = useAppRouter();
    const queries = usePageQueries();

    return useCallback(
        async (...resources: Resource[]) => {
            if (queries.signal.aborted) {
                return;
            }

            await queries.invalidate(resources);
            if (!queries.signal.aborted) {
                const leaf = router.state.matches.at(-1)?.id;
                await router.invalidate({ sync: true, filter: (match) => match.id === leaf });
            }
        },
        [queries, router],
    );
}

type Options = { scroll?: boolean; ignoreBlocker?: boolean };

export function useRouter() {
    const router = useAppRouter();

    return useMemo(() => {
        function navigate(path: string, replace: boolean, options?: Options) {
            const url = new URL(path, location.href);
            if (!isAdminPage(url)) {
                throw new Error("Invalid page");
            }

            return router.navigate({
                to: url.pathname,
                search: parseSearch(url.search),
                hash: url.hash.slice(1),
                replace,
                ignoreBlocker: options?.ignoreBlocker,
                resetScroll: options?.scroll !== false,
                hashScrollIntoView: options?.scroll !== false,
            });
        }

        return {
            push: (path: string, options?: Options) => navigate(path, false, options),
            replace: (path: string, options?: Options) => navigate(path, true, options),
            refresh: () => {
                cancelPage();
                return router.invalidate({ sync: true });
            },
        };
    }, [router]);
}
