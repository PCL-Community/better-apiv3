import { ProjectPage } from "@/components/admin-page";
import { requireServerSession } from "@/infrastructure/auth/server";
import { ApiError } from "@/infrastructure/http/errors";
import { getOrganizationRole } from "@/modules/access/service";
import { listLobbyServices } from "@/modules/lobby/service";
import { getOrganization } from "@/modules/organizations/service";
import { getOrganizationProject } from "@/modules/projects/service";
import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { LobbyManager } from "./lobby-manager";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
    title: "大厅",
};

export default async function LobbyPage(
    {
        params,
    }: {
        params: Promise<{ orgId: string; projectId: string }>;
    },
) {
    const { orgId, projectId } = await params;
    const session = await requireServerSession();

    let organization;
    let role;
    let project;
    let services;
    try {
        [organization, role, project, services] = await Promise.all([
            getOrganization(session.user.id, orgId),
            getOrganizationRole(session.user.id, orgId),
            getOrganizationProject(session.user.id, orgId, projectId),
            listLobbyServices(session.user.id, orgId, projectId),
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

    const canManageSensitive = role === "maintainer" || role === "owner";

    return (
        <ProjectPage
            organizationId={orgId}
            projectId={projectId}
            breadcrumbs={[
                { label: "组织", href: "/admin" },
                { label: organization.name, href: `/admin/organizations/${orgId}` },
                { label: "项目", href: `/admin/organizations/${orgId}/projects` },
                {
                    label: project.name,
                    href: `/admin/organizations/${orgId}/projects/${projectId}`,
                },
                { label: "大厅" },
            ]}
            title="大厅"
        >
            <LobbyManager
                organizationId={orgId}
                projectId={projectId}
                services={services}
                canManage={role !== "viewer"}
                canManageCredentials={canManageSensitive}
            />
        </ProjectPage>
    );
}
