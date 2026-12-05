import { ProjectPage } from "@/components/admin-page";
import { requireServerSession } from "@/infrastructure/auth/server";
import { ApiError } from "@/infrastructure/http/errors";
import { getOrganizationRole } from "@/modules/access/service";
import { getOrganization } from "@/modules/organizations/service";
import { getOrganizationProject } from "@/modules/projects/service";
import { listProjectReleases } from "@/modules/releases/service";
import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { ReleaseManager } from "./release-manager";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
    title: "版本",
};

export default async function ReleasesPage(
    {
        params,
    }: {
        params: Promise<{
            orgId: string;
            projectId: string
        }>;
    },
) {
    const { orgId, projectId } = await params;
    const session = await requireServerSession();

    let organization;
    let role;
    let project;
    let releases;
    try {
        [organization, role, project, releases] = await Promise.all([
            getOrganization(session.user.id, orgId),
            getOrganizationRole(session.user.id, orgId),
            getOrganizationProject(session.user.id, orgId, projectId),
            listProjectReleases(session.user.id, orgId, projectId),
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
                { label: "版本" },
            ]}
            title="版本"
        >
            <ReleaseManager
                organizationId={orgId}
                projectId={projectId}
                releases={releases}
                canManage={role !== "viewer"}
            />
        </ProjectPage>
    );
}
