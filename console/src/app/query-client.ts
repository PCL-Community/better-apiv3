import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";

import { ApiClientError } from "@/api/errors";

import { cancelConfirmations } from "./session-events";

export function clearSession() {
    cancelConfirmations();
    queryClient.clear();
}

export function handleSessionError(error: unknown) {
    if (error instanceof ApiClientError && error.status === 401 && location.pathname !== "/login") {
        clearSession();
        const search = new URLSearchParams({ destination: location.pathname + location.search });
        location.replace(`/login?${search}`);
    }
}

export const queryClient = new QueryClient({
    queryCache: new QueryCache({
        onError(error, query) {
            if (query.queryKey[0] !== "account" || query.queryKey.length !== 1) {
                handleSessionError(error);
            }
        },
    }),
    mutationCache: new MutationCache({ onError: handleSessionError }),
    defaultOptions: {
        queries: {
            retry: false,
            networkMode: "always",
            refetchOnWindowFocus: false,
            refetchOnMount: false,
            refetchOnReconnect: false,
            staleTime: 15_000,
            gcTime: 180_000,
        },
        mutations: { retry: false, networkMode: "always", gcTime: 0 },
    },
});

export function writeOutcomeUnknown(error: unknown) {
    return (
        (error instanceof DOMException && error.name === "AbortError")
        || (error instanceof ApiClientError
            && (error.status === 0 || error.status === 408 || error.status >= 500))
    );
}

export function refreshAfterWrite(refresh: () => Promise<unknown>) {
    return (_result: unknown, error: Error | null) => {
        if (!error || writeOutcomeUnknown(error)) {
            return refresh();
        }
    };
}

export function orgKey(orgId: string) {
    return ["organizations", orgId] as const;
}

export function projectKey({ orgId, projectId }: { orgId: string; projectId: string }) {
    return [...orgKey(orgId), "projects", projectId] as const;
}

export function invalidateProject(scope: Parameters<typeof projectKey>[0], ...resources: string[]) {
    return Promise.all(
        resources.map((name) =>
            queryClient.invalidateQueries({ queryKey: [...projectKey(scope), name] }),
        ),
    );
}
