import { AdminPage } from "@/components/admin-page";
import type { ProjectInput } from "@/client/queries";

import { getPublicLobbyStatus, listLobbyCredentials, listLobbyServices } from "@/client/lobby";
import { loadProject } from "@/client/projects";

import { getTranslations } from "@/client/language";
import { notFound } from "@/client/navigation";

import { ServiceDetail } from "./service-detail";

export async function load(input: ProjectInput<"serviceId">) {
    const {
        params: { projectId },
        queries: { read },
    } = input;
    const { serviceId } = input.params;
    const [{ orgId, organization, role, project }, services, { status: health }] =
        await Promise.all([
            loadProject(input),
            listLobbyServices(read, input.params.orgId, projectId),
            getPublicLobbyStatus(read, projectId),
        ]);
    const service = services.find((item) => item.id === serviceId) ?? notFound();
    const canManageSensitive = role === "maintainer" || role === "owner";
    const credentials = canManageSensitive
        ? await listLobbyCredentials(read, projectId, serviceId)
        : [];
    const status = health.services.find((item) => item.slug === service.slug) ?? null;

    return {
        title: getTranslations("Lobby")("serviceMetaTitle"),
        orgId,
        projectId,
        organization,
        role,
        project,
        service,
        credentials,
        status,
        canManageSensitive,
    };
}

export default function LobbyServicePage({
    orgId,
    projectId,
    organization,
    role,
    project,
    service,
    credentials,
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
                {
                    label: t("title"),
                    href: `/admin/organizations/${orgId}/projects/${projectId}/lobby`,
                },
                { label: service.name },
            ]}
            title={service.name}
        >
            <ServiceDetail
                projectId={projectId}
                service={service}
                credentials={credentials}
                status={status}
                heartbeatUrl={`${location.origin.replace(
                    /\/+$/,
                    "",
                )}/v3/${organization.slug}/${project.slug}/lobby/services/${service.slug}/heartbeat`}
                canManage={role !== "viewer"}
                canManageCredentials={canManageSensitive}
            />
        </AdminPage>
    );
}
