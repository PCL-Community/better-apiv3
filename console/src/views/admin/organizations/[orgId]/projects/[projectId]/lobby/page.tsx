import { AdminPage } from "@/components/admin-page";
import type { ProjectInput } from "@/client/queries";

import { getPublicLobbyStatus, listLobbyServices } from "@/client/lobby";
import { loadProject } from "@/client/projects";

import { getTranslations } from "@/client/language";

import { LobbyManager } from "./lobby-manager";

export async function load(input: ProjectInput) {
    const {
        params: { projectId },
        queries: { read },
    } = input;
    const [{ orgId, organization, role, project }, services, { status }] = await Promise.all([
        loadProject(input),
        listLobbyServices(read, input.params.orgId, projectId),
        getPublicLobbyStatus(read, projectId),
    ]);
    const canManageSensitive = role === "maintainer" || role === "owner";

    return {
        title: getTranslations("Lobby")("title"),
        orgId,
        projectId,
        organization,
        role,
        project,
        services,
        status,
        canManageSensitive,
    };
}

export default function LobbyPage({
    orgId,
    projectId,
    organization,
    role,
    project,
    services,
    status,
    canManageSensitive,
}: Awaited<ReturnType<typeof load>>) {
    const t = getTranslations("Lobby");
    const tOrgs = getTranslations("Orgs");
    const tProjects = getTranslations("Projects");

    return (
        <AdminPage
            breadcrumbs={[
                { label: tOrgs("title"), href: "/admin" },
                { label: organization.name, href: `/admin/organizations/${orgId}` },
                { label: tProjects("title"), href: `/admin/organizations/${orgId}/projects` },
                {
                    label: project.name,
                    href: `/admin/organizations/${orgId}/projects/${projectId}`,
                },
                { label: t("title") },
            ]}
            title={t("title")}
        >
            <LobbyManager
                organizationId={orgId}
                projectId={projectId}
                services={services}
                health={status}
                canManage={role !== "viewer"}
                canManageCredentials={canManageSensitive}
            />
        </AdminPage>
    );
}
