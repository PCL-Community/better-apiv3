import type { CredentialDto, LobbyServiceDto } from "./types";
import type { ResultOf, Payload } from "./contract";
import { read, post } from "@/lib/api";

function snapshot(project: string) {
    return read<ResultOf<"lobby">>(`/control/projects/${project}/lobby`);
}

export async function listLobbyServices(
    organizationId: string,
    projectId: string,
): Promise<LobbyServiceDto[]> {
    const { services } = await snapshot(projectId);

    return services.map(({ id, slug, settings: s }) => ({
        id,
        slug,
        organizationId,
        projectId,
        name: s.name,
        critical: s.critical,
        maintenance: s.maintenance,
        staleAfterSeconds: s.stale_after_seconds,
    }));
}

export async function getPublicLobbyStatus(project: string) {
    return { status: (await snapshot(project)).health };
}

export async function listLobbyCredentials(
    project: string,
    service: string,
): Promise<CredentialDto[]> {
    const { credentials } = await read<ResultOf<"lobbyCredentials">>(
        `/control/projects/${project}/lobby/${service}/credentials`,
    );

    return credentials.map((c) => ({
        id: c.id,
        tokenPrefix: c.token_prefix,
        createdAt: c.created_at,
        expiresAt: c.expires_at,
        revokedAt: c.revoked_at,
        lastUsedAt: c.last_used_at,
    }));
}

type Change = Extract<
    Payload<"changeContent">,
    {
        kind: "create_service" | "delete_service" | "set_service" | "revoke_credential";
    }
>;

export function changeLobby(project: string, edit: Change) {
    return post(`/control/projects/${project}/content`, edit);
}

export function issueCredential(project: string, service: string) {
    return post<{ token: string }>(`/control/projects/${project}/content`, {
        kind: "issue_credential",
        service,
    } satisfies Payload<"changeContent">);
}
