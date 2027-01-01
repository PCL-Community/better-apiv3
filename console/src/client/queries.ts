import { QueryClient, queryOptions } from "@tanstack/react-query";
import { createContext, useContext } from "react";
import { apiFetch } from "@/lib/api";
import type { Account } from "./accounts";

export const queryClient = new QueryClient({
    defaultOptions: {
        queries: {
            retry: false,
            networkMode: "always",
            refetchOnWindowFocus: false,
            refetchOnMount: false,
            refetchOnReconnect: false,
            staleTime: Infinity,
            gcTime: Infinity,
        },
        mutations: { retry: false, networkMode: "always", gcTime: 0 },
    },
});

export type Resource =
    | "settings"
    | "release-settings"
    | "repositories"
    | "plans"
    | "distribution"
    | "mirrors"
    | "lobby"
    | "credentials"
    | "announcements"
    | "security"
    | "access"
    | "overview";

function resource(path: string) {
    const pieces = path.split("?", 1)[0].split("/");
    if (pieces.at(-1) === "credentials") {
        return "credentials";
    }

    return pieces[2] === "projects" || pieces[2] === "organizations"
        ? (pieces[4] ?? "overview")
        : pieces[2];
}

let generation = 0;

export class PageQueries {
    private readonly scope;

    constructor(
        private readonly client: QueryClient,
        path: string,
        readonly signal: AbortSignal,
    ) {
        const [, org, project] =
            /^\/admin\/organizations\/([^/]+)(?:\/projects\/([^/]+))?/.exec(path) ?? [];
        this.scope = [++generation, org ?? null, project ?? null] as const;
        signal.addEventListener("abort", () => client.removeQueries({ queryKey: this.scope }), {
            once: true,
        });
    }

    options<T>(path: string, ...parameters: (string | number)[]) {
        return queryOptions({
            queryKey: [...this.scope, resource(path), path, ...parameters] as const,
            queryFn: ({ signal }) =>
                apiFetch<T>(path, { signal: AbortSignal.any([this.signal, signal]) }),
        });
    }

    read = <T>(path: string) => {
        this.signal.throwIfAborted();
        return this.client.fetchQuery(this.options<T>(path));
    };

    current<T>(path: string) {
        return this.client.getQueryData<T>(this.options<T>(path).queryKey);
    }

    set<T>(path: string, value: T) {
        this.signal.throwIfAborted();
        this.client.setQueryData(this.options<T>(path).queryKey, value);
    }

    fresh = <T>(path: string) => {
        this.signal.throwIfAborted();
        return this.client.fetchQuery({ ...this.options<T>(path), staleTime: 0, gcTime: 0 });
    };

    account() {
        return this.client.fetchQuery({ ...this.options<Account>("/control/me"), staleTime: 0 });
    }

    async invalidate(resources: Resource[]) {
        await Promise.all(
            resources.map((name) =>
                this.client.invalidateQueries({
                    queryKey: [...this.scope, name],
                    refetchType: "none",
                }),
            ),
        );
    }
}

export type Read = PageQueries["read"];

export type PageInput<Names extends string = never> = {
    params: Record<Names, string>;
    searchParams: Record<string, string | undefined>;
    account: Account;
    queries: PageQueries;
};

export type OrganizationInput = PageInput<"orgId">;
export type ProjectInput<Names extends string = never> = PageInput<"orgId" | "projectId" | Names>;

export const PageData = createContext<PageQueries | null>(null);

export function usePageQueries() {
    const queries = useContext(PageData);
    if (!queries) {
        throw new Error("Missing page data");
    }
    return queries;
}
