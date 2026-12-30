import { ProjectPage } from "@/components/admin-page";
import { ApiClientError as ApiError } from "@/lib/api";

import { getOrganizationRole, getOrganization } from "@/client/accounts";
import { getPublicLobbyStatus, listLobbyCredentials, listLobbyServices } from "@/client/lobby";
import { getOrganizationProject } from "@/client/projects";

import type { Metadata } from "next";
import { getTranslations } from "@/client/language";
import { notFound } from "@/client/navigation";

import { ServiceDetail } from "./service-detail";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("Lobby");
    return {
        title: t("serviceMetaTitle"),
    };
}

export default async function LobbyServicePage({
    params,
}: {
    params: Promise<{ orgId: string; projectId: string; serviceId: string }>;
}) {
    const { orgId, projectId, serviceId } = await params;
    const [t, tOrgs, tProjects] = await Promise.all([
        getTranslations("Lobby"),
        getTranslations("Orgs"),
        getTranslations("Projects"),
    ]);

    let organization;
    let role;
    let project;
    let services;
    try {
        [organization, role, project, services] = await Promise.all([
            getOrganization(orgId),
            getOrganizationRole(orgId),
            getOrganizationProject(orgId, projectId),
            listLobbyServices(orgId, projectId),
        ]);
    } catch (error) {
        if (error instanceof ApiError && error.status === 404) {
            notFound();
        }
        throw error;
    }

    if (!role) {
        notFound();
    }

    const service = services.find((item) => item.id === serviceId);
    if (!service) {
        notFound();
    }

    const canManageSensitive = role === "maintainer" || role === "owner";
    const [publicStatus, credentials] = await Promise.all([
        getPublicLobbyStatus(projectId).catch(() => null),
        canManageSensitive ? listLobbyCredentials(projectId, serviceId) : Promise.resolve([]),
    ]);

    const status = publicStatus?.status.services.find((item) => item.slug === service.slug) ?? null;

    return (
        <ProjectPage
            organizationId={orgId}
            projectId={projectId}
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
        </ProjectPage>
    );
}
