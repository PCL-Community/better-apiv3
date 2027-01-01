import { createFileRoute } from "@tanstack/react-router";

import { apiFetch } from "@/api/client";
import { ApiClientError } from "@/api/errors";
import { searchFields } from "@/app/navigation";
import LoginPage from "@/features/security/login";

function destination(url?: string) {
    if (!url || !/^\/admin(?:$|[/?])/.test(url)) {
        return "/admin";
    }

    const next = new URL(url, location.origin);

    return next.origin === location.origin && /^\/admin(?:$|\/)/.test(next.pathname)
        ? next.pathname + next.search
        : "/admin";
}

export const Route = createFileRoute("/login")({
    validateSearch: (values: Record<string, unknown>) =>
        searchFields(values, "error", "destination"),
    beforeLoad: async ({ search, abortController }) => {
        try {
            await apiFetch("/control/me", { signal: abortController.signal });
            abortController.signal.throwIfAborted();
            location.replace(destination(search.destination));
        } catch (error) {
            if (!(error instanceof ApiClientError) || error.status !== 401) {
                throw error;
            }
        }
    },
    component: LoginPage,
});
