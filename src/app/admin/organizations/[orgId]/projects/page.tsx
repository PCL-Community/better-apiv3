import { AdminPage } from "@/components/admin-page";
import { ProjectTable } from "@/components/admin/project-table";
import { requireServerSession } from "@/infrastructure/auth/server";
import { ApiError } from "@/infrastructure/http/errors";
import { getOrganization } from "@/modules/organizations/service";
import { listOrganizationProjects } from "@/modules/projects/service";
import type { Metadata } from "next";
import { notFound } from "next/navigation";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
    title: "项目",
};

export default async function ProjectsPage(
    {
        params,
    }: {
        params: Promise<{ orgId: string }>;
    },
) {
    const { orgId } = await params;
    const session = await requireServerSession();

    let organization;
    try {
        organization = await getOrganization(session.user.id, orgId);
    } catch (error) {
        if (error instanceof ApiError && error.status === 404) {
            notFound();
        }
        throw error;
    }

    const projects = await listOrganizationProjects(session.user.id, orgId);
    const canManage = organization.role !== "viewer";

    return (
        <AdminPage
            breadcrumbs={[
                { label: "组织", href: "/admin" },
                { label: organization.name, href: `/admin/organizations/${orgId}` },
                { label: "项目" },
            ]}
            title="项目"
        >
            <ProjectTable
                organizationId={orgId}
                projects={projects}
                canManage={canManage}
            />
        </AdminPage>
    );
}
