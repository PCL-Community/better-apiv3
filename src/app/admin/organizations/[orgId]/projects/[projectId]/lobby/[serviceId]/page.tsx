import { ProjectPage } from "@/components/admin-page";
import { requireServerSession } from "@/infrastructure/auth/server";
import { ApiError } from "@/infrastructure/http/errors";
import { getOrganizationRole } from "@/modules/access/service";
import {
    getPublicLobbyStatus,
    listLobbyCredentials,
    listLobbyServices,
} from "@/modules/lobby/service";
import { getOrganization } from "@/modules/organizations/service";
import { getOrganizationProject } from "@/modules/projects/service";
import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { ServiceDetail } from "./service-detail";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
    title: "大厅服务",
};

export default async function LobbyServicePage(
    {
        params,
    }: {
        params: Promise<{ orgId: string; projectId: string; serviceId: string }>;
    },
) {
    const { orgId, projectId, serviceId } = await params;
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

    const service = services.find((item) => item.id === serviceId);
    if (!service) {
        notFound();
    }

    const canManageSensitive = role === "maintainer" || role === "owner";
    const [publicStatus, credentials] = await Promise.all([
        getPublicLobbyStatus(organization.slug, project.slug).catch(() => null),
        canManageSensitive
            ? listLobbyCredentials(session.user.id, orgId, projectId, serviceId)
            : Promise.resolve([]),
    ]);

    const status = publicStatus?.status.services.find((item) => item.slug === service.slug) ?? null;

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
                {
                    label: "大厅",
                    href: `/admin/organizations/${orgId}/projects/${projectId}/lobby`,
                },
                { label: service.name },
            ]}
            title={service.name}
        >
            <ServiceDetail
                organizationId={orgId}
                projectId={projectId}
                service={service}
                credentials={credentials}
                status={status}
                canManage={role !== "viewer"}
                canManageCredentials={canManageSensitive}
            />
        </ProjectPage>
    );
}
