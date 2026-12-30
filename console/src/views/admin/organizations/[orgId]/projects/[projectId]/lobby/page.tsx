import { ProjectPage } from "@/components/admin-page";
import { ApiClientError as ApiError } from "@/lib/api";

import { getOrganizationRole, getOrganization } from "@/client/accounts";
import { getPublicLobbyStatus, listLobbyServices } from "@/client/lobby";
import { getOrganizationProject } from "@/client/projects";

import type { Metadata } from "next";
import { getTranslations } from "@/client/language";
import { notFound } from "@/client/navigation";

import { LobbyManager } from "./lobby-manager";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("Lobby");
    return {
        title: t("title"),
    };
}

export default async function LobbyPage({
    params,
}: {
    params: Promise<{ orgId: string; projectId: string }>;
}) {
    const { orgId, projectId } = await params;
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

    const { status } = await getPublicLobbyStatus(projectId);
    const canManageSensitive = role === "maintainer" || role === "owner";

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
        </ProjectPage>
    );
}
