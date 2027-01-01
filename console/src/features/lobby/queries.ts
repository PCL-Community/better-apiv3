import { queryOptions, useMutation } from "@tanstack/react-query";

import { apiFetch, post } from "@/api/client";
import type { Payload, ResultOf } from "@/api/contract";
import {
    invalidateProject,
    projectKey,
    queryClient,
    refreshAfterWrite,
    writeOutcomeUnknown,
} from "@/app/query-client";
import { useProjectScope, type ProjectScope } from "@/features/projects/queries";

export type PublicLobbyStatusDto = ResultOf<"lobby">["health"];
export type LobbyServiceDto = ReturnType<typeof serviceRows>[number];
export type CredentialDto = ReturnType<typeof credentialRows>[number];

export function serviceRows(services: ResultOf<"lobby">["services"], scope: ProjectScope) {
    return services.map(({ id, slug, settings }) => ({
        id,
        slug,
        organizationId: scope.orgId,
        projectId: scope.projectId,
        name: settings.name,
        critical: settings.critical,
        maintenance: settings.maintenance,
        staleAfterSeconds: settings.stale_after_seconds,
    }));
}

export function credentialRows({ credentials }: ResultOf<"lobbyCredentials">) {
    return credentials.map((c) => ({
        id: c.id,
        tokenPrefix: c.token_prefix,
        createdAt: c.created_at,
        expiresAt: c.expires_at,
        revokedAt: c.revoked_at,
        lastUsedAt: c.last_used_at,
    }));
}

export function lobbyOptions(scope: ProjectScope) {
    return queryOptions({
        queryKey: [...projectKey(scope), "lobby"],
        queryFn: ({ signal }) =>
            apiFetch<ResultOf<"lobby">>(`/control/projects/${scope.projectId}/lobby`, {
                signal,
            }),
        select: ({ health, services }) => ({
            health,
            services: serviceRows(services, scope),
        }),
        staleTime: 10_000,
        refetchInterval: 15_000,
        refetchOnWindowFocus: "always",
    });
}

export function credentialOptions(scope: ProjectScope, service: string) {
    return queryOptions({
        queryKey: [...projectKey(scope), "credentials", service],
        queryFn: ({ signal }) =>
            apiFetch<ResultOf<"lobbyCredentials">>(
                `/control/projects/${scope.projectId}/lobby/${service}/credentials`,
                { signal },
            ),
        select: credentialRows,
        gcTime: 5000,
        staleTime: 0,
    });
}

type Change = Extract<
    Payload<"changeContent">,
    {
        kind: "create_service" | "delete_service" | "set_service" | "revoke_credential";
    }
>;

export function useChangeLobby() {
    const scope = useProjectScope();
    return useMutation({
        mutationFn: (edit: Change) => post(`/control/projects/${scope.projectId}/content`, edit),
        onSettled: (_, error, edit) => {
            if (!error || writeOutcomeUnknown(error)) {
                return edit.kind === "revoke_credential"
                    ? invalidateProject(scope, "credentials")
                    : invalidateProject(scope, "lobby", "overview");
            }
        },
    });
}

export function useIssueCredential(service: string, display: (token: string) => void) {
    const scope = useProjectScope();
    return useMutation({
        mutationFn: async () => {
            const issued = await post<Extract<ResultOf<"changeContent">, { token: string }>>(
                `/control/projects/${scope.projectId}/content`,
                {
                    kind: "issue_credential",
                    service,
                } satisfies Payload<"changeContent">,
            );
            display(issued.token);
        },
        onSettled: refreshAfterWrite(() =>
            queryClient.invalidateQueries({ queryKey: credentialOptions(scope, service).queryKey }),
        ),
    });
}
