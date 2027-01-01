import { AdminPage } from "@/components/admin-page";
import { ProjectTable } from "@/components/admin/project-table";
import { organizationOf } from "@/client/accounts";
import { listOrganizationProjects } from "@/client/projects";
import type { OrganizationInput } from "@/client/queries";
import { getTranslations } from "@/client/language";

export async function load({ params: { orgId }, account, queries }: OrganizationInput) {
    const organization = organizationOf(account, orgId);
    const projects = await listOrganizationProjects(orgId, queries.read);
    return { title: getTranslations("Projects")("title"), orgId, organization, projects };
}

export default function ProjectsPage({
    title,
    orgId,
    organization,
    projects,
}: Awaited<ReturnType<typeof load>>) {
    const tOrgs = getTranslations("Orgs");
    const canManage = organization.role !== "viewer";

    return (
        <AdminPage
            breadcrumbs={[
                { label: tOrgs("title"), href: "/admin" },
                { label: organization.name, href: `/admin/organizations/${orgId}` },
                { label: title },
            ]}
            title={title}
        >
            <ProjectTable
                organizationId={orgId}
                projects={projects}
                canManage={canManage}
            />
        </AdminPage>
    );
}
