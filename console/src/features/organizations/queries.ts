import {
    queryOptions,
    useMutation,
    useInfiniteQuery,
    keepPreviousData,
    infiniteQueryOptions,
} from "@tanstack/react-query";
import { useRouteContext, useRouter } from "@tanstack/react-router";

import { apiFetch, post } from "@/api/client";
import { queryString, type Payload, type ResultOf, type QueryOf } from "@/api/contract";
import { ApiClientError } from "@/api/errors";
import { orgKey, queryClient, refreshAfterWrite } from "@/app/query-client";
import { actionSignal } from "@/app/session-events";
import { differences } from "@/features/releases/changes";
import type { OrganizationDto } from "@/features/security/accounts";
import { confirmAction } from "@/features/security/confirmation";

function path(org: string) {
    return `/control/organizations/${org}`;
}

export function organizationOverview(org: string) {
    return queryOptions({
        queryKey: [...orgKey(org), "overview"],
        queryFn: ({ signal }) => apiFetch<ResultOf<"organization">>(path(org), { signal }),
        staleTime: 15_000,
    });
}

export function organizationProjects(org: string, search = "") {
    const q = search.trim();
    return infiniteQueryOptions({
        queryKey: [...orgKey(org), "overview", "projects", q],
        initialPageParam: 0,
        getNextPageParam: (data: ResultOf<"organizationProjects">) => data.next_offset,
        queryFn: ({ signal, pageParam }) =>
            apiFetch<ResultOf<"organizationProjects">>(
                `${path(org)}/projects${queryString({
                    q,
                    offset: pageParam || undefined,
                } satisfies QueryOf<"organizationProjects">)}`,
                { signal },
            ),
        staleTime: 15_000,
        gcTime: 60_000,
    });
}

type AccessFilters = Omit<QueryOf<"access">, "offset">;

export function accessOptions(org: string, filters: AccessFilters) {
    return infiniteQueryOptions({
        queryKey: [...orgKey(org), "access", filters],
        initialPageParam: 0,
        getNextPageParam: (data: ResultOf<"access">) => data.next_offset,
        queryFn: ({ signal, pageParam }) =>
            apiFetch<ResultOf<"access">>(
                `${path(org)}/access${queryString({ ...filters, offset: pageParam || undefined })}`,
                { signal },
            ),
        staleTime: 0,
        gcTime: 10_000,
    });
}

export function useAccess(org: string, filters: AccessFilters) {
    const result = useInfiniteQuery({
        ...accessOptions(org, filters),
        placeholderData: keepPreviousData,
    });
    const pages = result.data?.pages;
    const current = pages?.[0];
    const data = current && {
        ...current,
        members: pages.flatMap((p) => p.members),
        rules: pages.flatMap((p) => p.rules ?? []),
    };
    const changeAccess = useChangeAccess(data);
    return {
        result,
        changeAccess,
        members: data ? memberRows(data) : [],
        rules: data ? ruleRows(data) : [],
    };
}

function useUpdateOrganization(org: string) {
    const router = useRouter();
    return async () => {
        await Promise.all([
            queryClient.invalidateQueries({ queryKey: ["account"], refetchType: "none" }),
            ...["access", "overview", "audit"].map((name) =>
                queryClient.invalidateQueries({
                    queryKey: [...orgKey(org), name],
                    refetchType: "none",
                }),
            ),
        ]);
        await router.invalidate({ sync: true });
        await queryClient.refetchQueries({
            queryKey: [...orgKey(org), "access"],
            type: "active",
            predicate: (query) => query.state.isInvalidated,
        });
    };
}

function useChangeAccess(data: ResultOf<"access"> | undefined) {
    const { organization } = useRouteContext({ from: "/admin/_shell/organizations/$orgId" });
    const submit = useMutation({
        mutationFn: ({ edit, label }: { edit: Payload<"changeAccess">["edit"]; label: string }) =>
            changeAccess(data, organization, edit, label),
        onSettled: refreshAfterWrite(useUpdateOrganization(organization.id)),
    });
    return (edit: Payload<"changeAccess">["edit"], label: string) =>
        submit.mutateAsync({ edit, label });
}

export function useRenameOrganization(org: string) {
    return useMutation({
        mutationFn: (params: Payload<"renameOrganization">) =>
            post<ResultOf<"renameOrganization">>(`${path(org)}/name`, params),
        onSettled: refreshAfterWrite(useUpdateOrganization(org)),
    });
}

export function useCreateProject(org: string) {
    return useMutation({
        mutationFn: (params: Payload<"createProject">) =>
            post<ResultOf<"createProject">>(`${path(org)}/projects`, params),
        onSettled: refreshAfterWrite(() =>
            queryClient.invalidateQueries({ queryKey: [...orgKey(org), "overview"] }),
        ),
    });
}

function memberRows({ members }: ResultOf<"access">) {
    return members.map((m) => ({
        userId: m.identity_id,
        name: m.display_name,
        email: m.email || `@${m.login}`,
        image: m.avatar,
        explicitRole: m.explicit_role,
        grantRoles: m.grants,
        effectiveRole: m.role,
        disabledAt: m.disabled_at,
        createdAt: m.created_at,
        lastVerifiedAt: m.last_verified_at,
    }));
}

function ruleKind(
    target: NonNullable<ResultOf<"access">["rules"]>[number]["target"],
): NonNullable<AccessFilters["kind"]> {
    if ("user" in target) {
        return "github_user";
    }
    return "team" in target ? "github_team" : "github_org";
}

export type AccessRuleDto = ReturnType<typeof ruleRows>[number];
export type MemberDto = ReturnType<typeof memberRows>[number];

function ruleRows({ rules }: ResultOf<"access">) {
    return (rules ?? []).map(({ id, target, role, created_at }) => {
        if (!role) {
            throw new ApiClientError(500, "INVALID_ROLE", "Missing rule role");
        }

        return {
            id,
            role,
            enabled: true,
            createdAt: created_at,
            kind: ruleKind(target),
            githubUserId: "user" in target ? String(target.user) : null,
            githubOrgSlug:
                "organization" in target
                    ? target.organization
                    : "team" in target
                      ? target.team[0]
                      : null,
            githubTeamSlug: "team" in target ? target.team[1] : null,
        };
    });
}

export function githubId(value: string) {
    if (!/^[1-9]\d*$/.test(value.trim()) || !Number.isSafeInteger(Number(value))) {
        throw new ApiClientError(400, "VALIDATION_ERROR", "Invalid GitHub ID");
    }

    return Number(value);
}

async function changeAccess(
    existing: ResultOf<"access"> | undefined,
    organization: OrganizationDto,
    edit: Payload<"changeAccess">["edit"],
    label: string,
) {
    if (!existing) {
        throw new ApiClientError(409, "CONFLICT", "Access changed");
    }
    const signal = actionSignal();
    const org = organization.id;
    const current =
        edit.kind === "set_member"
            ? existing.members.find((m) => m.identity_id === edit.identity)
            : undefined;

    const removed =
        edit.kind === "delete_rule" ? existing.rules?.find((rule) => rule.id === edit.id) : null;
    const changes = differences(
        ["role", removed?.role ?? current?.explicit_role, "role" in edit ? edit.role : null],
        [
            "status",
            current ? !current.disabled : null,
            edit.kind === "set_member" ? !edit.disabled : null,
        ],
    );

    await confirmAction<"changeAccess">(
        `/control/organizations/${org}/access`,
        { edit, policy_version: existing.policy_version },
        {
            action: edit.kind.endsWith("rule") ? "rules" : "members",
            labels: [organization.name, label],
            changes,
        },
        signal,
    );
}
