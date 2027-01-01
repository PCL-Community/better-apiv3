import type { Read } from "./queries";
import type { ResultOf, Payload } from "./contract";
import {
    actionSignal,
    apiFetch,
    cancelPage,
    confirmAction,
    ApiClientError,
    notifySecurityChange,
    post,
} from "@/lib/api";
import type { AccessRuleDto, AuditLogListDto, MemberDto, OrganizationDto } from "./types";
import { notFound } from "./navigation";
import { differences } from "./changes";

export type Account = ResultOf<"account">;

export function organizationsOf(account: Account): OrganizationDto[] {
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

export function signIn() {
    const form = document.createElement("form");
    form.action = "/control/login";
    form.method = "post";

    const destination = document.createElement("input");
    destination.type = "hidden";
    destination.name = "destination";
    destination.value = new URLSearchParams(location.search).get("destination") ?? "/admin";

    form.appendChild(destination);
    document.body.appendChild(form);
    form.submit();
    form.remove();
}

export async function signOut() {
    await apiFetch("/control/logout", { method: "POST" });
    cancelPage();
    notifySecurityChange();
    location.replace("/login");
}

export const securitySummary = (read: Read) => read<ResultOf<"security">>("/control/security");

export function sudoStatus(organizationId: string, signal: AbortSignal) {
    return apiFetch<ResultOf<"sudoStatus">>(`/control/organizations/${organizationId}/sudo`, {
        signal,
    });
}

export async function endSudo(organizationId: string) {
    await post<ResultOf<"endSudo">>(`/control/organizations/${organizationId}/sudo/end`, {});
    notifySecurityChange();
}

function access(read: Read, id: string) {
    return read<ResultOf<"access">>(`/control/organizations/${id}/access`);
}

export async function listMembers(read: Read, id: string): Promise<MemberDto[]> {
    const { members } = await access(read, id);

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

export async function listAccessRules(read: Read, id: string): Promise<AccessRuleDto[]> {
    const { rules } = await access(read, id);

    return (rules ?? []).map(({ id, target, role, created_at }) => {
        if (!role) {
            throw new ApiClientError(500, "INVALID_ROLE", "Missing rule role");
        }

        return {
            id,
            role,
            enabled: true,
            createdAt: created_at,
            kind:
                "user" in target ? "github_user" : "team" in target ? "github_team" : "github_org",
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

export async function changeAccess(
    read: Read,
    org: string,
    edit: Payload<"changeAccess">["edit"],
    label: string,
) {
    const signal = actionSignal();
    const existing = await access(read, org);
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

    await confirmAction(
        `/control/organizations/${org}/access`,
        { edit, policy_version: existing.policy_version },
        {
            action: edit.kind.endsWith("rule") ? "rules" : "members",
            labels: [organizationOf(await read<Account>("/control/me"), org).name, label],
            changes,
        },
        signal,
    );
}

export async function listOrganizationAuditLogs(
    read: Read,
    org: string,
    query: URLSearchParams | { limit: number },
): Promise<AuditLogListDto> {
    const q =
        query instanceof URLSearchParams
            ? query
            : new URLSearchParams({ limit: String(query.limit) });
    const data = await read<ResultOf<"auditLog">>(`/control/organizations/${org}/audit?${q}`);

    return {
        nextCursor: data.next_cursor?.toString() ?? null,
        items: data.items.map((r) => ({
            id: String(r.id),
            organizationId: org,
            actorUserId: r.actor_id,
            actorName: r.actor_name,
            actorEmail: null,
            action: r.action,
            targetType: r.target_type,
            targetId: r.target_id,
            metadata: r.details,
            requestId: null,
            createdAt: r.created_at,
        })),
    };
}
