import { useRouter, useRouterState } from "@tanstack/react-router";
import { useEffect } from "react";

import { ApiClientError } from "@/api/errors";

export function useCursorRecovery({ firstPage, error }: { firstPage?: boolean; error?: unknown }) {
    const router = useRouter();
    const invalid =
        error instanceof ApiClientError
        && error.status === 400
        && error.problem?.errors?.some((issue) => issue.path === "cursor");
    const href = useRouterState({
        select: (state) =>
            (firstPage || invalid)
            && state.status === "idle"
            && new URLSearchParams(state.location.searchStr).has("cursor")
                ? state.location.href
                : undefined,
    });

    useEffect(() => {
        if (!href || router.state.location.href !== href) {
            return;
        }
        const { pathname, searchStr, hash } = router.state.location;
        const params = new URLSearchParams(searchStr);
        params.delete("cursor");
        void router.navigate({
            to: pathname,
            search: Object.fromEntries(params),
            hash,
            replace: true,
            resetScroll: false,
        });
    }, [href, router]);
    return Boolean(href);
}
