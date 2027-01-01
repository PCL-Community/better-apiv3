import { queryOptions, useMutation } from "@tanstack/react-query";

import { apiFetch, post } from "@/api/client";
import type { ResultOf } from "@/api/contract";
import { notFound } from "@/app/navigation";
import { clearSession, queryClient, refreshAfterWrite } from "@/app/query-client";
import { notifySecurityChange } from "@/app/session-events";

export type OrganizationDto = ReturnType<typeof organizationsOf>[number];

export type Account = ResultOf<"account">;

export function organizationsOf(account: Account) {
    return account.organizations.map((o) => ({
        id: o.id,
        slug: o.slug,
        name: o.name,
        role: o.role,
        policyVersion: o.policy_version,
        createdAt: o.created_at,
        updatedAt: o.updated_at,
    }));
}

export function organizationOf(account: Account, id: string) {
    return organizationsOf(account).find((o) => o.id === id) ?? notFound();
}

export function signIn(path = "/admin") {
    const form = document.createElement("form");
    form.action = "/control/login";
    form.method = "post";

    const destination = document.createElement("input");
    destination.type = "hidden";
    destination.name = "destination";
    destination.value = path;

    form.appendChild(destination);
    document.body.appendChild(form);
    form.submit();
    form.remove();
}

export async function signOut() {
    await apiFetch("/control/logout", { method: "POST" });
    clearSession();
    notifySecurityChange();
    location.replace("/login");
}

export const securityOptions = queryOptions({
    queryKey: ["account", "security"],
    queryFn: ({ signal }) => apiFetch<ResultOf<"security">>("/control/security", { signal }),
    staleTime: 0,
    gcTime: 5000,
});

export function useSecurityMutation<T>(mutationFn: (input: T) => Promise<void>) {
    return useMutation({
        mutationFn,
        onSettled: refreshAfterWrite(async () => {
            notifySecurityChange();
            await queryClient.invalidateQueries({ queryKey: ["account"] });
        }),
    });
}

async function sudoStatus(organizationId: string, signal: AbortSignal) {
    return apiFetch<ResultOf<"sudoStatus">>(`/control/organizations/${organizationId}/sudo`, {
        signal,
    });
}

export async function endSudo(organizationId: string) {
    await post<ResultOf<"endSudo">>(`/control/organizations/${organizationId}/sudo/end`, {});
    notifySecurityChange();
}

export function sudoOptions(orgId?: string) {
    return queryOptions({
        queryKey: ["account", "sudo", orgId],
        enabled: !!orgId,
        queryFn: async ({ signal }) => {
            if (!orgId) {
                return null;
            }
            const start = performance.now();
            const { remainingSeconds } = await sudoStatus(orgId, signal);
            return { deadline: start + remainingSeconds * 1000 };
        },
        gcTime: 0,
        staleTime: 0,
        refetchOnMount: "always",
        refetchOnWindowFocus: "always",
        refetchInterval: ({ state }) =>
            state.error
                ? 5000
                : state.data && state.data.deadline - performance.now() > 30000
                  ? 30000
                  : false,
    });
}
