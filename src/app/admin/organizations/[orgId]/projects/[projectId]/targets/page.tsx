import { ProjectPage } from "@/components/admin-page";
import { requireServerSession } from "@/infrastructure/auth/server";
import { ApiError } from "@/infrastructure/http/errors";
import { getOrganizationRole } from "@/modules/access/service";
import { getOrganization } from "@/modules/organizations/service";
import { getOrganizationProject, listProjectTargets } from "@/modules/projects/service";
import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { TargetManager } from "./target-manager";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
    title: "项目目标",
};

export default async function TargetsPage(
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
    let targets;
    try {
        [organization, role, project, targets] = await Promise.all([
            getOrganization(session.user.id, orgId),
            getOrganizationRole(session.user.id, orgId),
            getOrganizationProject(session.user.id, orgId, projectId),
            listProjectTargets(session.user.id, orgId, projectId),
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
                { label: "目标" },
            ]}
            title="目标"
        >
            <TargetManager
                organizationId={orgId}
                projectId={projectId}
                targets={targets}
                canManage={role !== "viewer"}
            />
        </ProjectPage>
    );
}
