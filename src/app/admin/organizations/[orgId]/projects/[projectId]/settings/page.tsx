import { ProjectPage } from "@/components/admin-page";
import { requireServerSession } from "@/infrastructure/auth/server";
import { ApiError } from "@/infrastructure/http/errors";
import { getOrganizationRole } from "@/modules/access/service";
import { getOrganization } from "@/modules/organizations/service";
import { getOrganizationProject } from "@/modules/projects/service";
import { LinkButton } from "@primer/react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { ProjectSettingsForm } from "./project-settings-form";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
    title: "项目设置",
};

export default async function ProjectSettingsPage(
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
    try {
        [organization, role, project] = await Promise.all([
            getOrganization(session.user.id, orgId),
            getOrganizationRole(session.user.id, orgId),
            getOrganizationProject(session.user.id, orgId, projectId),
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
                { label: "设置" },
            ]}
            title="项目设置"
        >
            <div style={{ display: "grid", gap: 16 }}>
                <ProjectSettingsForm
                    project={project}
                    canManage={role !== "viewer"}
                    canManageLocales={role === "maintainer" || role === "owner"}
                />
                <LinkButton
                    href={`/admin/organizations/${orgId}/projects/${projectId}/settings/signing-keys`}
                >
                    管理签名公钥
                </LinkButton>
            </div>
        </ProjectPage>
    );
}
