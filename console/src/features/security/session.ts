import { queryOptions } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useEffect } from "react";

import { apiFetch } from "@/api/client";
import { clearSession, handleSessionError, orgKey, queryClient } from "@/app/query-client";
import { cancelConfirmations, securityChannel } from "@/app/session-events";

import type { Account } from "./accounts";

const account = queryOptions({
    queryKey: ["account"],
    staleTime: 0,
    gcTime: Infinity,
    queryFn: ({ signal }) => apiFetch<Account>("/control/me", { signal }),
});

export async function verifyAccount(allowCached = false) {
    const last = queryClient.getQueryData(account.queryKey);
    if (last && allowCached && !queryClient.getQueryState(account.queryKey)?.isInvalidated) {
        return last;
    }

    const next = await queryClient.query(account);
    if (!last || last === next) {
        return next;
    }

    if (next.sessionId !== last.sessionId || next.user.id !== last.user.id) {
        clearSession();
        location.replace(location.href);
        throw new DOMException("Session changed", "AbortError");
    }

    for (const org of last.organizations) {
        const current = next.organizations.find((o) => o.id === org.id);
        if (
            !current
            || current.role !== org.role
            || current.policy_version !== org.policy_version
        ) {
            queryClient.removeQueries({ queryKey: orgKey(org.id) });
        }
    }
    return next;
}

export function useSessionChanges(session: Account) {
    const router = useRouter();

    useEffect(() => {
        const channel = securityChannel();
        const controller = new AbortController();
        const { signal } = controller;

        async function check() {
            if (document.hidden || signal.aborted) {
                return;
            }

            try {
                const current = await verifyAccount();
                if (
                    !signal.aborted
                    && current !== session
                    && JSON.stringify(current) !== JSON.stringify(session)
                ) {
                    cancelConfirmations();
                    await router.invalidate({ sync: true });
                }
            } catch (error) {
                if (!signal.aborted) {
                    handleSessionError(error);
                    await queryClient.invalidateQueries({
                        queryKey: account.queryKey,
                        refetchType: "none",
                    });
                }
            }
        }

        channel?.addEventListener(
            "message",
            () => {
                void queryClient.invalidateQueries({ queryKey: ["account", "sudo"] });
                void queryClient.invalidateQueries({ queryKey: ["account", "security"] });
                void check();
            },
            { signal },
        );
        document.addEventListener("visibilitychange", check, { signal });
        window.addEventListener("focus", check, { signal });
        window.addEventListener("apiv3:access-denied", check, { signal });
        return () => {
            controller.abort();
            channel?.close();
        };
    }, [session, router]);
}
