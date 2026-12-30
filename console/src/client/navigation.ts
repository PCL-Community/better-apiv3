import { ApiClientError } from "@/lib/api";
import { createContext } from "react";

export const PagePath = createContext("/admin");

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

function refresh() {
    window.dispatchEvent(new Event("apiv3:load"));
}

function navigate(
    method: "pushState" | "replaceState",
    path: string,
    options?: { scroll?: boolean },
) {
    const url = new URL(path, location.href);

    if (!isAdminPage(url)) {
        throw new Error("Invalid page");
    }

    history[method](null, "", url);
    refresh();

    if (options?.scroll !== false) {
        window.scrollTo({ top: 0, behavior: "instant" });
    }
}

const navigation = {
    refresh,
    push: (path: string, options?: { scroll?: boolean }) => navigate("pushState", path, options),
    replace: (path: string, options?: { scroll?: boolean }) =>
        navigate("replaceState", path, options),
};

export function useRouter() {
    return navigation;
}
