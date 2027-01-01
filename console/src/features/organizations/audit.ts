import { infiniteQueryOptions } from "@tanstack/react-query";

import { apiFetch } from "@/api/client";
import { queryString, type QueryOf, type ResultOf } from "@/api/contract";
import { orgKey } from "@/app/query-client";

type Filters = Pick<QueryOf<"auditLog">, "action" | "targetType">;

export function auditTrail(orgId: string, { action = "", targetType = "" }: Filters = {}) {
    const filters = { action, targetType };
    return infiniteQueryOptions({
        queryKey: [...orgKey(orgId), "audit", filters],
        initialPageParam: undefined as number | undefined,
        getNextPageParam: (page: ResultOf<"auditLog">) => page.next_cursor ?? undefined,
        queryFn: ({ signal, pageParam }) =>
            apiFetch<ResultOf<"auditLog">>(
                `/control/organizations/${orgId}/audit${queryString({
                    ...filters,
                    limit: 50,
                    cursor: pageParam,
                })}`,
                { signal },
            ),
        staleTime: 0,
        gcTime: 5000,
    });
}
